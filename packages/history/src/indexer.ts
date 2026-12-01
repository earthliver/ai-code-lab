import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync, watch, type FSWatcher } from 'node:fs'
import { basename, dirname, join, sep } from 'node:path'
import type { IndexProgress } from '@efpat/shared/history'
import { HEAD_BYTES, headHash, readLines } from './jsonl'

export type { IndexProgress }
import { PARSER_VERSION, RecordParser } from './parse'
import { IndexStore, mergePatch, type FileRow, type SessionAcc, type SubagentMeta } from './store'
import { cleanText, clip } from './text'

export interface IndexerOptions {
  claudeDir: string
  /**
   * папка изолированных домашних папок аккаунтов приложения (<homes>/<id>): у доп. аккаунтов Claude там свои
   * журналы (CLAUDE_CONFIG_DIR) — индексируются с аккаунтом id
   */
  accountHomes?: string
  /** журналы чатов приложения (API, локальные модели, Grok) — источник app */
  appTranscriptsDir?: string
  log?: (level: 'info' | 'warn' | 'error', msg: string) => void
  onProgress?: (p: IndexProgress) => void
  onUpdated?: (sessions: string[]) => void
}

/** Аккаунт журналов основной папки Claude (как MAIN_CLAUDE_ID в @efpat/shared/accounts). */
export const MAIN_ACCOUNT = 'claude-main'

/** Папка журналов Claude Code и чей это вход. */
interface ClaudeRoot {
  projects: string
  account: string
}

interface SourceInfo {
  path: string
  account: string
  kind: 'main' | 'subagent'
  session: string
  agentId: string
  workflow?: string
  mtime: number
  size: number
}

const BATCH = 5000
type St = { mtimeMs: number; size: number } | null
const yieldNow = () => new Promise<void>((r) => setImmediate(r))
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export const sessionKey = (nativeId: string) => `claude:${nativeId}`

type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number }

/**
 * Токены хода из нарастающего итога разговора (Codex). Итог уменьшился (новый процесс начал счёт заново) — ход
 * равен текущему итогу.
 */
export function usageDelta(prev: Tokens | null, cur: Tokens): Tokens {
  if (!prev) return cur
  const keys = ['input', 'output', 'cacheRead', 'cacheWrite'] as const
  if (keys.some((k) => cur[k] < prev[k])) return cur
  return { input: cur.input - prev.input, output: cur.output - prev.output, cacheRead: cur.cacheRead - prev.cacheRead, cacheWrite: cur.cacheWrite - prev.cacheWrite }
}

export class Indexer {
  private queue: Promise<unknown> = Promise.resolve()
  private progress: IndexProgress = { phase: 'idle', filesTotal: 0, filesDone: 0, msgs: 0, dupSkipped: 0, badLines: 0, startedAt: 0 }
  private lastEmit = 0
  private watchers: FSWatcher[] = []
  private pending = new Set<string>()
  private pendingTimer: NodeJS.Timeout | null = null
  private rescanTimer: NodeJS.Timeout | null = null

  constructor(
    readonly store: IndexStore,
    private readonly opts: IndexerOptions,
  ) {}

  get projectsDir(): string {
    return join(this.opts.claudeDir, 'projects')
  }

  /** Основная папка Claude и папки доп. аккаунтов Claude (у которых уже есть журналы). */
  roots(): ClaudeRoot[] {
    const out: ClaudeRoot[] = [{ projects: this.projectsDir, account: MAIN_ACCOUNT }]
    const homes = this.opts.accountHomes
    if (!homes || !existsSync(homes)) return out
    try {
      for (const e of readdirSync(homes, { withFileTypes: true })) {
        const projects = join(homes, e.name, 'projects')
        if (e.isDirectory() && existsSync(projects)) out.push({ projects, account: e.name })
      }
    } catch {
      // папка аккаунтов недоступна — только основная
    }
    return out
  }

  /** Папка журналов, к которой относится путь (основная — если ни одна не подошла). */
  private rootOf(path: string): ClaudeRoot | null {
    const p = path.toLowerCase()
    return this.roots().find((r) => p.startsWith(r.projects.toLowerCase() + sep)) ?? null
  }

  status(): IndexProgress {
    return { ...this.progress }
  }

  /** Все задания записи — по одному. */
  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const run = this.queue.then(job, job)
    this.queue = run.catch(() => undefined)
    return run
  }

  private emit(force = false): void {
    const now = Date.now()
    if (!force && now - this.lastEmit < 250) return
    this.lastEmit = now
    this.opts.onProgress?.(this.status())
  }

  /** Журналы сессий и субагентов на диске — во всех папках Claude. */
  listSources(): SourceInfo[] {
    const out: SourceInfo[] = []
    for (const r of this.roots()) this.listRoot(r, out)
    return out
  }

  private listRoot(r: ClaudeRoot, out: SourceInfo[]): void {
    const root = r.projects
    if (!existsSync(root)) return
    const stat = (p: string): St => {
      try {
        const st = statSync(p)
        return { mtimeMs: st.mtimeMs, size: st.size }
      } catch {
        return null
      }
    }
    for (const proj of readdirSync(root, { withFileTypes: true })) {
      if (!proj.isDirectory()) continue
      const pdir = join(root, proj.name)
      let entries
      try {
        entries = readdirSync(pdir, { withFileTypes: true })
      } catch {
        continue
      }
      for (const e of entries) {
        if (e.isFile() && e.name.endsWith('.jsonl')) {
          const id = e.name.slice(0, -6)
          const st = stat(join(pdir, e.name))
          if (st) out.push({ path: join(pdir, e.name), account: r.account, kind: 'main', session: sessionKey(id), agentId: '', mtime: st.mtimeMs, size: st.size })
        } else if (e.isDirectory() && UUID_RE.test(e.name)) {
          const sub = join(pdir, e.name, 'subagents')
          if (existsSync(sub)) this.walkSubagents(sub, sessionKey(e.name), undefined, out, stat, r.account)
        }
      }
    }
  }

  private walkSubagents(dir: string, session: string, workflow: string | undefined, out: SourceInfo[], stat: (p: string) => St, account: string): void {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const p = join(dir, e.name)
      if (e.isDirectory()) this.walkSubagents(p, session, e.name.startsWith('wf_') ? e.name : workflow, out, stat, account)
      else if (e.isFile() && e.name.startsWith('agent-') && e.name.endsWith('.jsonl')) {
        const st = stat(p)
        if (st) out.push({ path: p, account, kind: 'subagent', session, agentId: e.name.slice(6, -6), workflow, mtime: st.mtimeMs, size: st.size })
      }
    }
  }

  /** Полный проход: быстрый список сессий, затем все файлы (сначала свежие), history.jsonl, планы. */
  runFull(): Promise<void> {
    return this.enqueue(async () => {
      const t0 = Date.now()
      const sources = this.listSources()
      const changed = sources.filter((s) => {
        const row = this.store.getFile(s.path)
        return !row || row.size !== s.size || row.mtime !== s.mtime || row.parser_version !== PARSER_VERSION
      })
      this.progress = { phase: 'quick', filesTotal: changed.length, filesDone: 0, msgs: 0, dupSkipped: 0, badLines: 0, startedAt: t0 }
      this.emit(true)
      await this.quickPass(changed.filter((s) => s.kind === 'main'))
      this.opts.onUpdated?.([])
      this.progress.phase = 'full'
      this.emit(true)
      // сначала основные журналы (они создают сессии), внутри — свежие первыми
      changed.sort((a, b) => (a.kind === b.kind ? b.mtime - a.mtime : a.kind === 'main' ? -1 : 1))
      const touched = new Set<string>()
      for (const s of changed) {
        try {
          if (await this.indexSource(s)) touched.add(s.session)
        } catch (e) {
          this.progress.lastError = `${basename(s.path)}: ${(e as Error).message}`
          this.opts.log?.('warn', `индекс: ${this.progress.lastError}`) // i18n-ignore лог
        }
        this.progress.filesDone++
        this.emit()
        if (touched.size >= 20) {
          this.opts.onUpdated?.([...touched])
          touched.clear()
        }
      }
      for (const k of await this.indexHistoryFile()) touched.add(k)
      for (const k of await this.indexPlans()) touched.add(k)
      for (const k of await this.indexAppTranscripts()) touched.add(k)
      this.progress.phase = 'idle'
      this.progress.finishedAt = Date.now()
      this.emit(true)
      this.opts.onUpdated?.([...touched])
      this.opts.log?.('info', `индекс: ${changed.length} файлов, ${this.progress.msgs} сообщений, повторов пропущено ${this.progress.dupSkipped}, ${((Date.now() - t0) / 1000).toFixed(1)} с`) // i18n-ignore лог
    })
  }

  /**
   * Быстрый проход по новым сессиям: начало и конец файла дают папку, даты, заголовок и первый запрос —
   * список сессий готов за секунды, пока полная индексация идёт в фоне.
   */
  private async quickPass(sources: SourceInfo[]): Promise<void> {
    const fresh = sources.filter((s) => !this.store.db.prepare('SELECT 1 FROM session WHERE key = ? AND indexed = 1').get(s.session))
    this.store.begin()
    let n = 0
    for (const s of fresh) {
      try {
        const acc: SessionAcc = {}
        let firstPrompt: string | undefined
        const parser = new RecordParser(false)
        const take = async (start: number, maxBytes: number) => {
          let read = 0
          for await (const line of readLines(s.path, start, () => undefined)) {
            read += line.len
            if (read > maxBytes) break
            let r
            try {
              r = JSON.parse(line.text)
            } catch {
              continue
            }
            const p = parser.parse(r)
            mergePatch(acc, p.patch)
            if (!firstPrompt) firstPrompt = p.msgs.find((m) => m.kind === 'prompt')?.body
          }
        }
        await take(0, 160 * 1024)
        if (s.size > 320 * 1024) await take(this.lineStartNear(s.path, s.size - 160 * 1024), 160 * 1024)
        this.store.ensureSession(s.session, s.session.slice(7), 'claude')
        this.store.applyPatch(s.session, acc)
        this.store.db.prepare('UPDATE session SET first_prompt = coalesce(first_prompt, ?), size_bytes = ? WHERE key = ?').run(firstPrompt?.slice(0, 400) ?? null, s.size, s.session)
        this.store.refreshTitle(s.session)
      } catch (e) {
        this.opts.log?.('warn', `быстрый проход ${basename(s.path)}: ${(e as Error).message}`) // i18n-ignore лог
      }
      if (++n % 50 === 0) {
        this.store.commit()
        await yieldNow()
        this.store.begin()
      }
    }
    this.store.commit()
  }

  /** Смещение начала строки не раньше pos (хвост файла читается с целой строки). */
  private lineStartNear(path: string, pos: number): number {
    const fd = openSync(path, 'r')
    try {
      const buf = Buffer.allocUnsafe(2 * 1024 * 1024)
      const n = readSync(fd, buf, 0, buf.length, pos)
      const nl = buf.subarray(0, n).indexOf(10)
      return nl < 0 ? pos : pos + nl + 1
    } finally {
      closeSync(fd)
    }
  }

  /** Один изменившийся файл (из наблюдения): по очереди с остальными заданиями. */
  indexPath(path: string): Promise<boolean> {
    return this.enqueue(async () => {
      const src = this.sourceFor(path)
      if (!src) return false
      const prev = this.progress.phase
      this.progress.phase = prev === 'idle' ? 'update' : prev
      try {
        const changed = await this.indexSource(src)
        if (changed) this.opts.onUpdated?.([src.session])
        return changed
      } finally {
        this.progress.phase = prev
      }
    })
  }

  private sourceFor(path: string): SourceInfo | null {
    if (!path.endsWith('.jsonl') || !existsSync(path)) return null
    const root = this.rootOf(path)
    if (!root) return null
    const st = statSync(path)
    const parts = path.split(sep)
    const name = basename(path)
    const sub = parts.lastIndexOf('subagents')
    if (sub > 0 && name.startsWith('agent-')) {
      const wf = parts.slice(sub + 1, -1).find((p) => p.startsWith('wf_'))
      return { path, account: root.account, kind: 'subagent', session: sessionKey(parts[sub - 1]!), agentId: name.slice(6, -6), workflow: wf, mtime: st.mtimeMs, size: st.size }
    }
    if (dirname(dirname(path)).toLowerCase() === root.projects.toLowerCase() && UUID_RE.test(name.slice(0, -6)))
      return { path, account: root.account, kind: 'main', session: sessionKey(name.slice(0, -6)), agentId: '', mtime: st.mtimeMs, size: st.size }
    return null
  }

  /** Индексирует новое в файле. true — что-то изменилось. */
  private async indexSource(s: SourceInfo): Promise<boolean> {
    const st = statSync(s.path)
    const size = st.size
    const mtime = st.mtimeMs
    let row: FileRow = this.store.ensureFile(s.path, s.kind, s.session, s.agentId)
    const stale = row.parser_version !== PARSER_VERSION
    if (!stale && row.size === size && row.mtime === mtime) return false
    let rewritten = stale || size < row.offset
    if (!rewritten && row.offset > 0 && row.head_len > 0) rewritten = (await headHash(s.path, row.head_len)) !== row.head_hash
    if (rewritten && row.offset > 0) {
      this.store.begin()
      this.store.dropFile(row.id)
      this.store.commit()
      row = this.store.getFile(s.path)!
    }
    let offset = rewritten ? 0 : row.offset
    let seq = rewritten ? 0 : row.seq

    this.store.begin()
    try {
      if (s.kind === 'main') this.claimSession(s.session)
      else {
        this.store.ensureSession(s.session, s.session.slice(7), 'claude')
        this.store.upsertSubagent(s.session, s.agentId, { ...this.readMeta(s.path), workflow: s.workflow, fileId: row.id })
      }
      const parser = new RecordParser(s.kind === 'subagent', offset > 0)
      if (offset > 0) for (const [k, v] of this.store.toolNames(s.session, s.agentId)) parser.toolNames.set(k, v)
      // чей вход: папка журнала (основная или доп. аккаунта Claude)
      const acc: SessionAcc = s.kind === 'main' ? { account: s.account } : {}
      const seen = new Set<string>()
      let batch = 0
      let end = offset
      let firstTs = 0
      for await (const line of readLines(s.path, offset, (e) => (end = e))) {
        seq++
        // переписанные копии записей (тот же uuid) отсекаются без JSON.parse
        const i1 = line.text.indexOf('"uuid":"')
        if (i1 >= 0 && line.text.lastIndexOf('"uuid":"') === i1 && seen.has(line.text.substr(i1 + 8, 36))) {
          this.progress.dupSkipped++
          continue
        }
        let r
        try {
          r = JSON.parse(line.text)
        } catch {
          this.progress.badLines++
          continue
        }
        if (typeof r.uuid === 'string') {
          if (seen.has(r.uuid)) {
            this.progress.dupSkipped++
            continue
          }
          seen.add(r.uuid)
        }
        const p = parser.parse(r)
        mergePatch(acc, p.patch)
        if (!firstTs && p.patch.ts) firstTs = p.patch.ts
        for (const m of p.msgs) {
          if (this.store.insertMsg(s.session, s.agentId, seq, m, row.id, line.off, line.len)) {
            batch++
            this.progress.msgs++
          }
          if (m.kind === 'subagent_answer' && m.ref && s.kind === 'main')
            this.store.endSubagent(s.session, { agentId: m.ref, status: String(m.data?.status ?? 'completed'), summary: m.body.slice(0, 500), ts: m.ts })
        }
        if (p.usage) this.store.insertUsage(s.session, { ...p.usage, agentId: s.agentId })
        for (const t of p.touches) this.store.insertTouch(s.session, t)
        if (p.launch && s.kind === 'main') this.store.launchSubagent(s.session, p.launch, p.patch.ts ?? 0)
        if (batch >= BATCH) {
          if (s.kind === 'main') this.store.applyPatch(s.session, acc)
          this.store.commit()
          this.emit()
          await yieldNow()
          this.store.begin()
          batch = 0
        }
      }
      if (s.kind === 'main') {
        this.store.applyPatch(s.session, acc)
        this.store.db.prepare('UPDATE session SET size_bytes = ?, file_id = ? WHERE key = ?').run(size, row.id, s.session)
      } else if (firstTs) this.store.upsertSubagent(s.session, s.agentId, { startedAt: firstTs })
      const headLen = Math.min(end, HEAD_BYTES)
      this.store.saveFile(row.id, { size, mtime, offset: end, headHash: headLen ? await headHash(s.path, headLen) : null, headLen, parserVersion: PARSER_VERSION, seq })
      this.store.recomputeSession(s.session)
      this.store.commit()
      return true
    } catch (e) {
      this.store.rollback()
      throw e
    }
  }

  /** Сессия получает настоящий журнал: запросы из history.jsonl больше не нужны. */
  private claimSession(key: string): void {
    this.store.ensureSession(key, key.slice(7), 'claude')
    const s = this.store.db.prepare('SELECT history_only FROM session WHERE key = ?').get(key) as { history_only: number } | undefined
    if (s?.history_only) {
      const hist = this.store.getFile(join(this.opts.claudeDir, 'history.jsonl'))
      if (hist) {
        const ids = this.store.db.prepare('SELECT id FROM msg WHERE session = ? AND file_id = ?').all(key, hist.id) as { id: number }[]
        for (const { id } of ids) this.store.deleteMsg(id)
      }
      this.store.db.prepare("UPDATE session SET history_only = 0, source = 'claude' WHERE key = ?").run(key)
    }
  }

  private readMeta(jsonlPath: string): SubagentMeta {
    const p = jsonlPath.replace(/\.jsonl$/, '.meta.json')
    try {
      const m = JSON.parse(readFileSync(p, 'utf8'))
      return {
        agentType: typeof m.agentType === 'string' ? m.agentType : undefined,
        description: typeof m.description === 'string' ? m.description.slice(0, 300) : undefined,
        toolUseId: typeof m.toolUseId === 'string' ? m.toolUseId : undefined,
        model: typeof m.model === 'string' ? m.model : undefined,
      }
    } catch {
      return {}
    }
  }

  /**
   * ~/.claude/history.jsonl: запросы, набранные в CLI и расширении. Индексируются только для сессий,
   * у которых нет журнала (старые, удалённые) — остальные запросы уже есть в журналах.
   */
  private async indexHistoryFile(): Promise<string[]> {
    const path = join(this.opts.claudeDir, 'history.jsonl')
    if (!existsSync(path)) return []
    const st = statSync(path)
    let row = this.store.ensureFile(path, 'history', null)
    if (row.size === st.size && row.mtime === st.mtimeMs && row.parser_version === PARSER_VERSION) return []
    let rewritten = row.parser_version !== PARSER_VERSION || st.size < row.offset
    if (!rewritten && row.offset > 0 && row.head_len > 0) rewritten = (await headHash(path, row.head_len)) !== row.head_hash
    if (rewritten && row.offset > 0) {
      this.store.begin()
      this.store.dropFile(row.id)
      this.store.commit()
      row = this.store.getFile(path)!
    }
    let seq = rewritten ? 0 : row.seq
    let end = rewritten ? 0 : row.offset
    const touched = new Set<string>()
    const hasLog = this.store.db.prepare("SELECT 1 FROM session WHERE key = ? AND history_only = 0 AND source = 'claude' AND file_id IS NOT NULL")
    const mkHist = this.store.db.prepare("INSERT OR IGNORE INTO session(key, native_id, source, history_only, cwd, project) VALUES (?, ?, 'history', 1, ?, ?)")
    this.store.begin()
    try {
      for await (const line of readLines(path, end, (e) => (end = e))) {
        seq++
        let r
        try {
          r = JSON.parse(line.text)
        } catch {
          continue
        }
        if (typeof r.sessionId !== 'string' || typeof r.display !== 'string') continue
        const key = sessionKey(r.sessionId)
        if (hasLog.get(key)) continue
        const project = typeof r.project === 'string' ? r.project : null
        mkHist.run(key, r.sessionId, project, project)
        const pasted = r.pastedContents && typeof r.pastedContents === 'object' ? Object.values(r.pastedContents) : []
        const text = [r.display, ...pasted.map((p) => (p && typeof (p as { content?: unknown }).content === 'string' ? (p as { content: string }).content : ''))].filter(Boolean).join('\n\n')
        const ts = Number(r.timestamp) || 0
        const [body, cut] = clip(cleanText(text), 64_000)
        if (this.store.insertMsg(key, '', seq, { uuid: `h${ts}-${seq}`, block: 0, kind: 'prompt', ts, flags: cut ? 8 : 0, body }, row.id, line.off, line.len)) this.progress.msgs++
        this.store.applyPatch(key, { tsMin: ts, tsMax: ts })
        touched.add(key)
      }
      for (const k of touched) this.store.recomputeSession(k)
      const headLen = Math.min(end, HEAD_BYTES)
      this.store.saveFile(row.id, { size: st.size, mtime: st.mtimeMs, offset: end, headHash: headLen ? await headHash(path, headLen) : null, headLen, parserVersion: PARSER_VERSION, seq })
      this.store.commit()
    } catch (e) {
      this.store.rollback()
      throw e
    }
    return [...touched]
  }

  /** ~/.claude/plans/*.md — каждый план отдельной записью (источник plan). */
  private async indexPlans(): Promise<string[]> {
    const dir = join(this.opts.claudeDir, 'plans')
    if (!existsSync(dir)) return []
    const touched: string[] = []
    this.store.begin()
    try {
      for (const name of readdirSync(dir)) {
        if (!name.endsWith('.md')) continue
        const path = join(dir, name)
        const st = statSync(path)
        const key = `plan:${name.slice(0, -3)}`
        const row = this.store.ensureFile(path, 'plan', key)
        if (row.size === st.size && row.mtime === st.mtimeMs && row.parser_version === PARSER_VERSION) continue
        this.store.dropFile(row.id)
        const text = readFileSync(path, 'utf8')
        const title = /^#\s+(.+)$/m.exec(text)?.[1]?.trim() ?? name.slice(0, -3)
        this.store.ensureSession(key, null, 'plan')
        this.store.db
          .prepare('UPDATE session SET custom_title = ?, started_at = ?, updated_at = ?, plan_path = ?, file_id = ?, size_bytes = ?, indexed = 1 WHERE key = ?')
          .run(title.slice(0, 200), st.mtimeMs, st.mtimeMs, path, row.id, st.size, key)
        const [body, cut] = clip(cleanText(text), 64_000)
        this.store.insertMsg(key, '', 1, { uuid: 'plan', block: 0, kind: 'plan', ts: st.mtimeMs, flags: cut ? 8 : 0, body, data: { path } }, row.id, 0, st.size)
        this.store.refreshTitle(key)
        this.store.saveFile(row.id, { size: st.size, mtime: st.mtimeMs, offset: st.size, headHash: null, headLen: 0, parserVersion: PARSER_VERSION, seq: 1 })
        touched.push(key)
      }
      this.store.commit()
    } catch (e) {
      this.store.rollback()
      throw e
    }
    return touched
  }

  /**
   * Чаты приложения: `<провайдер>/<ГГГГ-ММ>/<id>.jsonl` (пишет движок). Файлы маленькие — изменённый
   * переиндексируется целиком. Ключ сессии `app:<id>`, провайдер — в entrypoint, аккаунт — в version.
   */
  async indexAppTranscripts(only?: string[]): Promise<string[]> {
    const root = this.opts.appTranscriptsDir
    if (!root || !existsSync(root)) return []
    const files: string[] = only ?? []
    if (!only)
      for (const prov of readdirSync(root, { withFileTypes: true })) {
        if (!prov.isDirectory()) continue
        for (const month of readdirSync(join(root, prov.name), { withFileTypes: true })) {
          if (!month.isDirectory()) continue
          for (const f of readdirSync(join(root, prov.name, month.name))) if (f.endsWith('.jsonl')) files.push(join(root, prov.name, month.name, f))
        }
      }
    const touched: string[] = []
    this.store.begin()
    try {
      for (const path of files) {
        let st
        try {
          st = statSync(path)
        } catch {
          continue
        }
        const id = basename(path, '.jsonl')
        const key = `app:${id}`
        const row = this.store.ensureFile(path, 'app', key)
        if (row.size === st.size && row.mtime === st.mtimeMs && row.parser_version === PARSER_VERSION) continue
        this.store.dropFile(row.id)
        this.store.ensureSession(key, id, 'app')
        let seq = 0
        let off = 0
        let parent: string | null = null
        const acc: SessionAcc = {}
        let cost = 0
        // Codex пишет токены разговора нарастающим итогом (thread/tokenUsage total) — в индекс идут разности ходов
        let provider = ''
        let prevUsage: Tokens | null = null
        for (const raw of readFileSync(path, 'utf8').split('\n')) {
          const len = Buffer.byteLength(raw, 'utf8') + 1
          const lineOff = off
          off += len
          if (!raw.trim()) continue
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          let l: any
          try {
            l = JSON.parse(raw)
          } catch {
            this.progress.badLines++
            continue
          }
          seq++
          if (l.t === 'meta') {
            provider = String(l.provider ?? 'app')
            mergePatch(acc, {
              cwd: typeof l.cwd === 'string' ? l.cwd : undefined,
              entrypoint: provider,
              version: typeof l.accountLabel === 'string' ? l.accountLabel : undefined,
              account: typeof l.accountId === 'string' ? l.accountId : undefined,
              ts: Number(l.createdAt) || undefined,
            })
          } else if (l.t === 'title' && typeof l.title === 'string') {
            mergePatch(acc, { customTitle: l.title })
          } else if (l.t === 'user' && typeof l.text === 'string') {
            const [body, cut] = clip(cleanText(l.text), 64_000)
            const ts = Number(l.ts) || 0
            if (this.store.insertMsg(key, '', seq, { uuid: String(l.id), block: 0, kind: 'prompt', ts, flags: cut ? 8 : 0, body, data: { parent, images: l.images || undefined } }, row.id, lineOff, len))
              this.progress.msgs++
            mergePatch(acc, { ts: ts || undefined, lastPrompt: body.slice(0, 500) })
            parent = String(l.id)
          } else if (l.t === 'assistant') {
            const ts = Number(l.ts) || 0
            const model = typeof l.model === 'string' ? l.model : undefined
            if (typeof l.thinking === 'string' && l.thinking) {
              const [body, cut] = clip(cleanText(l.thinking), 16_000)
              this.store.insertMsg(key, '', seq, { uuid: String(l.id), block: 0, kind: 'thinking', ts, model, flags: cut ? 8 : 0, body }, row.id, lineOff, len)
            }
            if (typeof l.text === 'string' && l.text) {
              const [body, cut] = clip(cleanText(l.text), 64_000)
              if (this.store.insertMsg(key, '', seq, { uuid: String(l.id), block: 1, kind: 'answer', ts, model, flags: cut ? 8 : 0, body }, row.id, lineOff, len)) this.progress.msgs++
            }
            if (typeof l.error === 'string' && l.error)
              this.store.insertMsg(key, '', seq, { uuid: String(l.id), block: 2, kind: 'api_error', ts, flags: 0, body: clip(cleanText(l.error), 2000)[0] }, row.id, lineOff, len)
            if (l.stop === 'interrupted') this.store.insertMsg(key, '', seq, { uuid: String(l.id), block: 3, kind: 'interrupt', ts, flags: 0, body: 'Прервано пользователем' }, row.id, lineOff, len) // i18n-ignore текст в индексе (хранится, по нему ищут)
            if (l.usage && typeof l.usage === 'object') {
              const cur = { input: Number(l.usage.input) || 0, output: Number(l.usage.output) || 0, cacheRead: Number(l.usage.cacheRead) || 0, cacheWrite: Number(l.usage.cacheWrite) || 0 }
              const turn = provider === 'codex-chatgpt' ? usageDelta(prevUsage, cur) : cur
              if (provider === 'codex-chatgpt') prevUsage = cur
              this.store.insertUsage(key, { messageId: String(l.id), ts: ts || undefined, model, ...turn })
            }
            if (typeof l.costUsd === 'number') cost += l.costUsd
            mergePatch(acc, { ts: ts || undefined })
            parent = String(l.id)
          }
        }
        if (cost) acc.costUsd = Math.round(cost * 1e6) / 1e6
        this.store.applyPatch(key, acc)
        this.store.db.prepare('UPDATE session SET file_id = ?, size_bytes = ?, indexed = 1 WHERE key = ?').run(row.id, st.size, key)
        this.store.recomputeSession(key)
        this.store.saveFile(row.id, { size: st.size, mtime: st.mtimeMs, offset: st.size, headHash: null, headLen: 0, parserVersion: PARSER_VERSION, seq })
        touched.push(key)
      }
      this.store.commit()
    } catch (e) {
      this.store.rollback()
      throw e
    }
    return touched
  }

  /** Наблюдение за журналами: изменения подхватываются за ~1 с, полная сверка — раз в минуту. */
  watch(): void {
    const schedule = (p: string) => {
      this.pending.add(p)
      if (this.pendingTimer) return
      this.pendingTimer = setTimeout(() => {
        this.pendingTimer = null
        const paths = [...this.pending]
        this.pending.clear()
        for (const path of paths) void this.indexPath(path).catch((e) => this.opts.log?.('warn', `индекс ${basename(path)}: ${(e as Error).message}`)) // i18n-ignore лог
      }, 400)
    }
    // основная папка Claude и папки доп. аккаунтов, у которых уже есть журналы (новые подхватит полная сверка)
    for (const r of this.roots()) {
      if (!existsSync(r.projects) && r.account !== MAIN_ACCOUNT) continue
      try {
        this.watchers.push(
          watch(r.projects, { recursive: true }, (_ev, file) => {
            if (!file) return
            const f = String(file)
            if (f.endsWith('.jsonl')) schedule(join(r.projects, f))
            else if (f.endsWith('.meta.json')) schedule(join(r.projects, f.replace(/\.meta\.json$/, '.jsonl')))
          }),
        )
      } catch (e) {
        this.opts.log?.('warn', `наблюдение за журналами недоступно: ${(e as Error).message}`) // i18n-ignore лог
      }
    }
    const appDir = this.opts.appTranscriptsDir
    if (appDir) {
      try {
        mkdirSync(appDir, { recursive: true })
        let t: NodeJS.Timeout | null = null
        const changed = new Set<string>()
        this.watchers.push(
          watch(appDir, { recursive: true }, (_ev, file) => {
            if (!file || !String(file).endsWith('.jsonl')) return
            changed.add(join(appDir, String(file)))
            if (t) return
            t = setTimeout(() => {
              t = null
              const paths = [...changed]
              changed.clear()
              void this.enqueue(() => this.indexAppTranscripts(paths))
                .then((keys) => {
                  if (keys.length) this.opts.onUpdated?.(keys)
                })
                .catch((e) => this.opts.log?.('warn', `индекс чатов приложения: ${(e as Error).message}`)) // i18n-ignore лог
            }, 600)
          }),
        )
      } catch (e) {
        this.opts.log?.('warn', `наблюдение за чатами приложения недоступно: ${(e as Error).message}`) // i18n-ignore лог
      }
    }
    this.rescanTimer = setInterval(() => void this.runFull().catch(() => undefined), 60_000)
  }

  stop(): void {
    for (const w of this.watchers) w.close()
    this.watchers = []
    if (this.rescanTimer) clearInterval(this.rescanTimer)
    if (this.pendingTimer) clearTimeout(this.pendingTimer)
  }
}

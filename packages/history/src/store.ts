import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { dirname } from 'node:path'
import { PRAGMAS, SCHEMA, SCHEMA_VERSION, STEM_KINDS, TRIGRAM_KINDS } from './schema'
import type { AgentEnd, AgentLaunch, FileTouch, ParsedMsg, SessionPatch, UsageRow } from './parse'
import { normalize, stems } from './text'

export interface FileRow {
  id: number
  path: string
  kind: string
  session: string | null
  agent_id: string
  size: number
  mtime: number
  offset: number
  head_hash: string | null
  head_len: number
  parser_version: number
  seq: number
}

export interface SubagentMeta {
  agentType?: string
  description?: string
  toolUseId?: string
  model?: string
  workflow?: string
}

const TITLE_UUID = 'title'

/** Поля сессии, накопленные за проход по файлу. */
export type SessionAcc = Omit<SessionPatch, 'ts'> & { tsMin?: number; tsMax?: number }

const FIRST_WINS = ['cwd', 'entrypoint', 'slug'] as const

/** Добавляет поля записи к накопленным за проход. */
export function mergePatch(acc: SessionAcc, p: SessionPatch): void {
  for (const k of FIRST_WINS) if (p[k] !== undefined && acc[k] === undefined) acc[k] = p[k]
  for (const k of ['branch', 'version', 'aiTitle', 'customTitle', 'lastPrompt', 'prUrl', 'costUsd', 'planPath', 'skills', 'model', 'account'] as const)
    if (p[k] !== undefined) (acc as Record<string, unknown>)[k] = p[k]
  if (p.ts) {
    acc.tsMin = acc.tsMin ? Math.min(acc.tsMin, p.ts) : p.ts
    acc.tsMax = acc.tsMax ? Math.max(acc.tsMax, p.ts) : p.ts
  }
}

/** Хранилище индекса: одно соединение на запись (индексатор) и чтение (поиск) в той же утилите. */
export class IndexStore {
  readonly db: DatabaseSync
  private st: Record<string, StatementSync> = {}

  constructor(readonly path: string) {
    mkdirSync(dirname(path), { recursive: true })
    this.db = IndexStore.openChecked(path)
    this.prepare()
  }

  /** Открывает базу; если схема устарела — удаляет файл и создаёт заново. */
  private static openChecked(path: string): DatabaseSync {
    if (existsSync(path)) {
      try {
        const probe = new DatabaseSync(path)
        const row = probe.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value?: string } | undefined
        probe.close()
        if (Number(row?.value) !== SCHEMA_VERSION) IndexStore.remove(path)
      } catch {
        IndexStore.remove(path)
      }
    }
    const db = new DatabaseSync(path)
    db.exec(PRAGMAS)
    db.exec(SCHEMA)
    db.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES ('schema_version', ?)").run(String(SCHEMA_VERSION))
    return db
  }

  static remove(path: string): void {
    for (const p of [path, `${path}-wal`, `${path}-shm`]) rmSync(p, { force: true })
  }

  private prepare(): void {
    // lastInsertRowid общий на соединение, а FTS5 пишет свои служебные строки с rowid больше 2^53: Node 26 при
    // переводе его в number на любом следующем run() бросает ERR_OUT_OF_RANGE (Node 24 в Electron — нет). Запросы
    // на запись без RETURNING отдают результат BigInt — перевода нет; их результат почти нигде не читается
    const q = (sql: string) => {
      const st = this.db.prepare(sql)
      if (/^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql) && !/\bRETURNING\b/i.test(sql)) st.setReadBigInts(true)
      return st
    }
    this.st = {
      fileGet: q('SELECT * FROM source_file WHERE path = ?'),
      fileIns: q('INSERT INTO source_file(path, kind, session, agent_id) VALUES (?, ?, ?, ?) RETURNING id'),
      fileUpd: q('UPDATE source_file SET size = ?, mtime = ?, offset = ?, head_hash = ?, head_len = ?, parser_version = ?, seq = ?, error = ? WHERE id = ?'),
      fileReset: q('UPDATE source_file SET size = 0, mtime = 0, offset = 0, head_hash = NULL, head_len = 0, seq = 0 WHERE id = ?'),
      ftsDelByFile: q('DELETE FROM fts WHERE rowid IN (SELECT id FROM msg WHERE file_id = ?)'),
      triDelByFile: q('DELETE FROM fts_tri WHERE rowid IN (SELECT id FROM msg WHERE file_id = ?)'),
      msgDelByFile: q('DELETE FROM msg WHERE file_id = ?'),
      msgIns: q(`INSERT OR IGNORE INTO msg(session, agent_id, seq, uuid, block, kind, ts, model, tool, ref, flags, body, data, file_id, byte_off, byte_len)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
      ftsIns: q('INSERT INTO fts(rowid, text, stems, extra) VALUES (?, ?, ?, ?)'),
      triIns: q('INSERT INTO fts_tri(rowid, text) VALUES (?, ?)'),
      ftsDel: q('DELETE FROM fts WHERE rowid = ?'),
      triDel: q('DELETE FROM fts_tri WHERE rowid = ?'),
      msgDel: q('DELETE FROM msg WHERE id = ?'),
      sesEnsure: q('INSERT OR IGNORE INTO session(key, native_id, source) VALUES (?, ?, ?)'),
      sesGet: q('SELECT * FROM session WHERE key = ?'),
      usageIns: q('INSERT OR REPLACE INTO usage(session, message_id, ts, agent_id, model, input, output, cache_read, cache_write) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'),
      touchIns: q(`INSERT INTO file_touch(session, path, tool, first_ts, last_ts) VALUES (?, ?, ?, ?, ?)
                   ON CONFLICT(session, path, tool) DO UPDATE SET last_ts = max(last_ts, excluded.last_ts), n = n + 1`),
      subUpsert: q(`INSERT INTO subagent(session, agent_id, tool_use_id, agent_type, description, model, workflow, file_id, started_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(session, agent_id) DO UPDATE SET
                      tool_use_id = coalesce(excluded.tool_use_id, tool_use_id),
                      agent_type = coalesce(excluded.agent_type, agent_type),
                      description = coalesce(excluded.description, description),
                      model = coalesce(excluded.model, model),
                      workflow = coalesce(excluded.workflow, workflow),
                      file_id = coalesce(excluded.file_id, file_id),
                      started_at = coalesce(started_at, excluded.started_at)`),
      subEnd: q(`INSERT INTO subagent(session, agent_id, status, summary, ended_at) VALUES (?, ?, ?, ?, ?)
                 ON CONFLICT(session, agent_id) DO UPDATE SET status = excluded.status,
                   summary = coalesce(excluded.summary, summary), ended_at = max(coalesce(ended_at, 0), excluded.ended_at)`),
      titleFind: q("SELECT id FROM msg WHERE session = ? AND agent_id = '' AND uuid = 'title'"),
      toolNames: q("SELECT ref, tool FROM msg INDEXED BY msg_order WHERE session = ? AND agent_id = ? AND kind = 'tool_call' AND ref IS NOT NULL"),
      // INDEXED BY: без статистики планировщик выбирает индекс по виду и обходит все сообщения этого вида
      recAgg: q(`SELECT
          count(*) FILTER (WHERE agent_id = '' AND kind IN ('prompt', 'queued_prompt')) AS n_prompts,
          count(*) FILTER (WHERE kind = 'answer') AS n_answers,
          count(*) FILTER (WHERE kind = 'tool_call') AS n_tools,
          count(*) FILTER (WHERE (flags & 1) = 1) AS n_errors,
          count(*) FILTER (WHERE kind = 'interrupt') AS n_interrupts,
          count(*) FILTER (WHERE kind = 'system' AND tool = 'compact') AS n_compactions,
          min(ts) FILTER (WHERE ts > 0) AS t0,
          max(ts) AS t1
        FROM msg INDEXED BY msg_order WHERE session = ?`),
      recUsage: q(`SELECT sum(input) AS tin, sum(output) AS tout, sum(cache_read) AS tcr, sum(cache_write) AS tcw,
          group_concat(DISTINCT model) AS models FROM usage WHERE session = ?`),
      recSub: q('SELECT count(*) AS n FROM subagent WHERE session = ?'),
      recFirst: q("SELECT substr(body, 1, 400) AS body FROM msg INDEXED BY msg_order WHERE session = ? AND agent_id = '' AND kind = 'prompt' ORDER BY seq, block LIMIT 1"),
      recUpd: q(`UPDATE session SET n_prompts = ?, n_answers = ?, n_tools = ?, n_errors = ?, n_interrupts = ?, n_compactions = ?, n_subagents = ?,
          tokens_in = ?, tokens_out = ?, tokens_cache_read = ?, tokens_cache_write = ?, models = ?,
          first_prompt = coalesce(?, first_prompt), started_at = coalesce(?, started_at), updated_at = max(coalesce(updated_at, 0), ?), indexed = 1
        WHERE key = ?`),
    }
  }

  begin(): void {
    this.db.exec('BEGIN')
  }
  commit(): void {
    this.db.exec('COMMIT')
  }
  rollback(): void {
    try {
      this.db.exec('ROLLBACK')
    } catch {
      // транзакции не было
    }
  }

  getFile(path: string): FileRow | undefined {
    return this.st.fileGet!.get(path) as FileRow | undefined
  }

  ensureFile(path: string, kind: string, session: string | null, agentId = ''): FileRow {
    const row = this.getFile(path)
    if (row) return row
    this.st.fileIns!.get(path, kind, session, agentId)
    return this.getFile(path)!
  }

  saveFile(id: number, s: { size: number; mtime: number; offset: number; headHash: string | null; headLen: number; parserVersion: number; seq: number; error?: string | null }): void {
    this.st.fileUpd!.run(s.size, s.mtime, s.offset, s.headHash, s.headLen, s.parserVersion, s.seq, s.error ?? null, id)
  }

  /** Всё, что пришло из файла, убирается из индекса (файл переписан или сменился разбор). */
  dropFile(id: number): void {
    this.st.ftsDelByFile!.run(id)
    this.st.triDelByFile!.run(id)
    this.st.msgDelByFile!.run(id)
    this.st.fileReset!.run(id)
  }

  ensureSession(key: string, nativeId: string | null, source: string): void {
    this.st.sesEnsure!.run(key, nativeId, source)
  }

  /** Вставка сообщения и его строк в полнотекстовые таблицы. Возвращает id или 0 для повтора. */
  insertMsg(session: string, agentId: string, seq: number, m: ParsedMsg, fileId: number | null, off: number | null, len: number | null): number {
    const r = this.st.msgIns!.run(
      session,
      agentId,
      seq,
      m.uuid,
      m.block,
      m.kind,
      m.ts,
      m.model ?? null,
      m.tool ?? null,
      m.ref ?? null,
      m.flags,
      m.body,
      m.data ? JSON.stringify(m.data) : null,
      fileId,
      off,
      len,
    )
    if (!r.changes) return 0
    const id = Number(r.lastInsertRowid)
    const text = normalize(m.body)
    this.st.ftsIns!.run(id, text, STEM_KINDS.has(m.kind) ? stems(m.body) : '', m.paths?.length ? normalize(m.paths.join(' ')) : (m.tool ? normalize(m.tool) : ''))
    // у вызовов инструментов подстроки ищутся в начале (команда, путь), хвосты heredoc не нужны
    if (TRIGRAM_KINDS.has(m.kind) && text.length >= 3) this.st.triIns!.run(id, m.kind === 'tool_call' ? text.slice(0, 600) : text)
    return id
  }

  deleteMsg(id: number): void {
    this.st.ftsDel!.run(id)
    this.st.triDel!.run(id)
    this.st.msgDel!.run(id)
  }

  /** Поля сессии за проход по файлу: «первое побеждает» для начала, «последнее» для заголовков и ветки. */
  applyPatch(key: string, p: SessionAcc): void {
    const sets: string[] = []
    const vals: (string | number | null)[] = []
    const first = (col: string, v: unknown) => {
      if (v === undefined) return
      sets.push(`${col} = coalesce(${col}, ?)`)
      vals.push(v as string | number)
    }
    const last = (col: string, v: unknown) => {
      if (v === undefined) return
      sets.push(`${col} = ?`)
      vals.push(v as string | number)
    }
    first('cwd', p.cwd)
    first('project', p.cwd)
    first('entrypoint', p.entrypoint)
    first('slug', p.slug)
    last('branch', p.branch)
    last('version', p.version)
    last('ai_title', p.aiTitle)
    last('custom_title', p.customTitle)
    last('last_prompt', p.lastPrompt)
    last('pr_url', p.prUrl)
    last('cost_usd', p.costUsd)
    last('plan_path', p.planPath)
    last('account', p.account)
    if (p.skills) last('skills', JSON.stringify(p.skills))
    if (p.tsMin) {
      sets.push('started_at = min(coalesce(started_at, ?), ?)')
      vals.push(p.tsMin, p.tsMin)
    }
    if (p.tsMax) {
      sets.push('updated_at = max(coalesce(updated_at, 0), ?)')
      vals.push(p.tsMax)
    }
    if (!sets.length) return
    this.db.prepare(`UPDATE session SET ${sets.join(', ')} WHERE key = ?`).run(...vals, key)
  }

  insertUsage(session: string, u: UsageRow): void {
    this.st.usageIns!.run(session, u.messageId, u.ts ?? 0, u.agentId ?? '', u.model ?? null, u.input, u.output, u.cacheRead, u.cacheWrite)
  }

  insertTouch(session: string, t: FileTouch): void {
    this.st.touchIns!.run(session, t.path, t.tool, t.ts, t.ts)
  }

  upsertSubagent(session: string, agentId: string, meta: SubagentMeta & { fileId?: number; startedAt?: number }): void {
    this.st.subUpsert!.run(
      session,
      agentId,
      meta.toolUseId ?? null,
      meta.agentType ?? null,
      meta.description ?? null,
      meta.model ?? null,
      meta.workflow ?? null,
      meta.fileId ?? null,
      meta.startedAt ?? null,
    )
  }

  launchSubagent(session: string, l: AgentLaunch, ts: number): void {
    this.upsertSubagent(session, l.agentId, { toolUseId: l.toolUseId, description: l.description, model: l.model, startedAt: ts || undefined })
  }

  endSubagent(session: string, e: AgentEnd): void {
    this.st.subEnd!.run(session, e.agentId, e.status ?? null, e.summary ?? null, e.ts)
  }

  toolNames(session: string, agentId: string): Map<string, string> {
    const m = new Map<string, string>()
    for (const r of this.st.toolNames!.all(session, agentId) as { ref: string; tool: string }[]) m.set(r.ref, r.tool)
    return m
  }

  /** Счётчики, токены, даты и заголовок сессии — один проход по сообщениям сессии и её токенам. */
  recomputeSession(key: string): void {
    const a = this.st.recAgg!.get(key) as Record<string, number | null>
    const u = this.st.recUsage!.get(key) as Record<string, number | string | null>
    const sub = this.st.recSub!.get(key) as { n: number }
    const fp = this.st.recFirst!.get(key) as { body: string } | undefined
    this.st.recUpd!.run(
      a.n_prompts ?? 0,
      a.n_answers ?? 0,
      a.n_tools ?? 0,
      a.n_errors ?? 0,
      a.n_interrupts ?? 0,
      a.n_compactions ?? 0,
      sub.n,
      u.tin ?? 0,
      u.tout ?? 0,
      u.tcr ?? 0,
      u.tcw ?? 0,
      u.models ?? null,
      fp?.body ?? null,
      a.t0 ?? null,
      a.t1 ?? 0,
      key,
    )
    this.refreshTitle(key)
  }

  /** Заголовок: свой → от ИИ → первый запрос → последний запрос; индексируется как сообщение вида title. */
  refreshTitle(key: string): void {
    const s = this.st.sesGet!.get(key) as { title: string | null; custom_title: string | null; ai_title: string | null; first_prompt: string | null; last_prompt: string | null; started_at: number | null } | undefined
    if (!s) return
    // сессии SDK-приложений бывают без текста запроса (пустой блок) — тогда начало первого ответа
    const firstAnswer = () =>
      (this.db.prepare("SELECT substr(body, 1, 200) AS b FROM msg INDEXED BY msg_order WHERE session = ? AND agent_id = '' AND kind = 'answer' ORDER BY seq, block LIMIT 1").get(key) as { b?: string } | undefined)?.b
    const raw = s.custom_title || s.ai_title || s.first_prompt || s.last_prompt || firstAnswer() || ''
    const title = raw.replace(/\s+/g, ' ').trim().slice(0, 200)
    if (title === (s.title ?? '')) return
    this.db.prepare('UPDATE session SET title = ? WHERE key = ?').run(title || null, key)
    const old = this.st.titleFind!.get(key) as { id: number } | undefined
    if (old) this.deleteMsg(old.id)
    if (title)
      this.insertMsg(key, '', -1, { uuid: TITLE_UUID, block: 0, kind: 'title', ts: s.started_at ?? 0, flags: 0, body: title }, null, null, null)
  }

  close(): void {
    this.db.close()
  }
}

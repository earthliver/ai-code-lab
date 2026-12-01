import { open, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { SKILL_SOURCES, type SkillCounts, type SkillInfo, type SkillSource, type SkillsSnapshot } from '@efpat/shared/agentkit'
import { t } from '@efpat/shared/i18n'
import { claudeDirs, type ClaudeDirs } from './paths'

/*
 * Каталог скилов Claude Code и проверка frontmatter. Перенесено из своего расширения
 * claude-skills-statusbar (extension.js: parseFrontmatter, readScalar, collect и др.).
 *
 * Главный источник — журнал сессии: Claude Code при старте пишет вложение skill_listing —
 * ровно то, что видит модель, вместе со встроенными скилами (на диске их нет). Диск нужен для
 * файлов, флагов и линта.
 */

/** под этим префиксом Claude Code показывает скилы, синхронизированные с claude.ai */
const CLAUDEAI_PREFIX = 'anthropic-skills:'
/** предел длины description по спецификации Agent Skills */
const DESCRIPTION_LIMIT = 1024
/** сколько самых свежих журналов перебирать в поисках записи skill_listing */
const TRANSCRIPT_PROBE = 5
const READ_CHUNK = 1024 * 1024

// ---------------------------------------------------------------------------
// Frontmatter
//
// Полноценного YAML нет, поэтому разбор щадящий: вытаскиваем верхние ключи так, как их задумал
// автор, а места, на которых настоящий YAML-парсер Claude Code падает, записываем в problems.

export interface Frontmatter {
  fields: Record<string, unknown>
  problems: string[]
  /** те из problems, что относятся к значению поля: их снимает совпадение с листингом сессии */
  fieldProblems: string[]
  body: string
  yamlBroken: boolean
}

export function parseFrontmatter(text: string): Frontmatter {
  const res: Frontmatter = { fields: {}, problems: [], fieldProblems: [], body: '', yamlBroken: false }
  const lines = text.replace(/^﻿/, '').split(/\r?\n/)
  if (!/^---\s*$/.test(lines[0] || '')) {
    res.body = lines.join('\n')
    res.problems.push(t('нет frontmatter: файл должен начинаться с блока --- … ---'))
    return res
  }
  let end = -1
  for (let i = 1; i < lines.length; i++) {
    if (/^---\s*$/.test(lines[i]!)) {
      end = i
      break
    }
  }
  if (end < 0) {
    res.problems.push(t('frontmatter не закрыт строкой ---'))
    res.yamlBroken = true
    return res
  }
  res.body = lines.slice(end + 1).join('\n')
  const fm = lines.slice(1, end)
  let i = 0
  while (i < fm.length) {
    const m = /^([A-Za-z0-9_-]+)\s*:(?:\s+(.*)|\s*)$/.exec(fm[i]!)
    i++
    if (!m) continue
    const key = m[1]!
    const raw = (m[2] || '').replace(/\s+$/, '')
    const cont: string[] = []
    while (i < fm.length && (/^\s+\S/.test(fm[i]!) || /^\s*$/.test(fm[i]!))) cont.push(fm[i++]!)
    while (cont.length && /^\s*$/.test(cont[cont.length - 1]!)) cont.pop()
    const { value, problem } = readScalar(raw, cont)
    res.fields[key] = value
    if (problem) {
      const msg = t('поле {key}: {problem}', { key, problem })
      res.problems.push(msg)
      res.fieldProblems.push(msg)
      res.yamlBroken = true
    }
  }
  return res
}

/** Склейка строк по правилам YAML: соседние строки — через пробел, пустая — перевод строки. */
function fold(parts: string[]): string {
  let out = ''
  let pendingBreak = false
  for (const p of parts) {
    if (p === '') {
      out += '\n'
      pendingBreak = true
      continue
    }
    out += out && !pendingBreak ? ' ' + p : p
    pendingBreak = false
  }
  return out.trim()
}

function clip(s: string, n: number): string {
  s = String(s).replace(/\s+/g, ' ')
  return s.length > n ? s.slice(0, n - 1) + '…' : s
}

export function readScalar(raw: string, cont: string[]): { value: unknown; problem?: string } {
  // блочный скаляр: description: > или |
  const block = /^([|>])[+-]?\d*\s*(#.*)?$/.exec(raw)
  if (block) {
    const first = cont.find((l) => l.trim())
    const indent = first ? first.match(/^\s*/)![0].length : 0
    const body = cont.map((l) => (l.trim() ? l.slice(indent).replace(/\s+$/, '') : ''))
    return { value: block[1] === '|' ? body.join('\n').trim() : fold(body) }
  }

  // строка в кавычках, возможно на несколько строк
  if (raw.startsWith('"') || raw.startsWith("'")) {
    const q = raw[0]
    const text = fold([raw, ...cont.map((l) => l.trim())])
    let out = ''
    let j = 1
    let closed = false
    for (; j < text.length; j++) {
      const ch = text[j]
      if (q === '"' && ch === '\\' && j + 1 < text.length) {
        const nx = text[++j]
        out += nx === 'n' ? '\n' : nx === 't' ? '\t' : nx
        continue
      }
      if (ch === q) {
        if (q === "'" && text[j + 1] === "'") {
          out += "'"
          j++
          continue
        }
        closed = true
        break
      }
      out += ch
    }
    if (!closed) return { value: out, problem: t('не закрыта кавычка') }
    const tail = text.slice(j + 1).trim()
    if (tail && !tail.startsWith('#')) return { value: out, problem: t('после закрывающей кавычки идёт текст «{text}»', { text: clip(tail, 40) }) }
    return { value: out }
  }

  // вложенный список или словарь (allowed-tools:, metadata: …) — значение нам не нужно
  if (raw === '' && cont.length) {
    const head = cont.find((l) => l.trim())!.trim()
    if (head.startsWith('- ') || head === '-') {
      return {
        value: cont
          .map((l) => l.trim())
          .filter((l) => l.startsWith('-'))
          .map((l) => l.replace(/^-\s*/, '')),
      }
    }
    if (/^[A-Za-z0-9_-]+\s*:(\s|$)/.test(head)) return { value: {} }
  }

  // обычный скаляр без кавычек — здесь и ломается чаще всего
  const value = fold([raw, ...cont.map((l) => l.trim())])
  if (/^[[\]{}@`]/.test(value) || /^[-?:](\s|$)/.test(value)) {
    return { value, problem: t('значение без кавычек начинается со служебного символа YAML «{ch}»', { ch: value[0]! }) }
  }
  const colon = /:(\s|$)/.exec(value)
  if (colon) {
    const at = colon.index
    const around = value.slice(Math.max(0, at - 24), at + 12).replace(/\s+/g, ' ')
    return {
      value,
      problem:
        t('значение без кавычек содержит «: » («…{around}…»). YAML на этом ломается, и Claude Code не читает frontmatter целиком.', { around }) +
        ' ' +
        t('Возьмите значение в кавычки или запишите блоком через «>».'),
    }
  }
  const hash = value.indexOf(' #')
  if (hash >= 0) {
    // настоящий YAML молча отрежет всё после « #» как комментарий
    const cut = value.slice(0, hash).trim()
    return { value: cut, problem: t('всё после « #» YAML считает комментарием, описание обрезается до «{text}»', { text: clip(cut, 40) }) }
  }
  return { value }
}

function asBool(v: unknown): boolean {
  if (typeof v === 'boolean') return v
  return /^(true|yes|on)$/i.test(String(v || '').trim())
}

/**
 * Что Claude Code покажет модели, если frontmatter не разобрался: первую непустую строку текста
 * без решёток заголовка (проверено на 2.1.292).
 */
function fallbackDescription(body: string): string {
  const line =
    (body || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean) || ''
  return line.replace(/^#+\s*/, '')
}

const norm = (s: unknown) => String(s || '').replace(/\s+/g, ' ').trim()

// ---------------------------------------------------------------------------

type Transcript = { offset: number; rest: Buffer; listing: Map<string, string> | null; at: string | null; version: string | null }

function parseListingContent(content: unknown, names: string[]): Map<string, string> {
  const out = new Map<string, string>()
  // имена бывают с двоеточием (anthropic-skills:docs) — режем по известным именам, а не регэкспом
  const known = names.slice().sort((a, b) => b.length - a.length)
  let current: string | null = null
  for (const line of String(content || '').split('\n')) {
    const hit = line.startsWith('- ') ? known.find((n) => line.startsWith(`- ${n}:`) || line === `- ${n}`) : undefined
    if (hit) {
      current = hit
      out.set(hit, line.slice(2 + hit.length + 1).trim())
    } else if (current) {
      out.set(current, (out.get(current) + '\n' + line).trim())
    }
  }
  for (const n of names) if (!out.has(n)) out.set(n, '')
  return out
}

function applyListingLine(t: Transcript, line: string): void {
  let d: Record<string, unknown>
  try {
    d = JSON.parse(line) as Record<string, unknown>
  } catch {
    return
  }
  const a = d?.attachment as Record<string, unknown> | undefined
  if (!a || a.type !== 'skill_listing' || d.isSidechain) return
  const names = Array.isArray(a.names) ? a.names.filter((n): n is string => typeof n === 'string') : []
  const parsed = parseListingContent(a.content, names)
  // дельта (isInitial: false) — новый скил или правка описания существующего; удалений нет
  if (a.isInitial || !t.listing) t.listing = new Map()
  for (const [k, v] of parsed) t.listing.set(k, v)
  t.at = typeof d.timestamp === 'string' ? d.timestamp : t.at
  t.version = typeof d.version === 'string' ? d.version : t.version
}

async function samePath(a: string, b: string): Promise<boolean> {
  const n = async (p: string) => {
    let r = p
    try {
      r = await realpath(p)
    } catch {
      // нет папки — сравним как есть
    }
    r = resolve(r)
    return process.platform === 'win32' ? r.toLowerCase() : r
  }
  return (await n(a)) === (await n(b))
}

export interface SkillCatalogOptions {
  claudeDir: string
  /** личные скилы (по умолчанию <claudeDir>/skills) */
  skillsDir?: string
}

export class SkillCatalog {
  readonly dirs: ClaudeDirs
  private readonly userRoot: string
  private readonly fileCache = new Map<string, { sig: string; parsed: Frontmatter }>()
  private readonly transcripts = new Map<string, Transcript>()
  /** проблемы значений полей у скилов из файлов (снимаются, если Claude видит авторское описание) */
  private readonly fieldProblems = new WeakMap<SkillInfo, string[]>()

  constructor(opts: SkillCatalogOptions) {
    this.dirs = claudeDirs(opts.claudeDir)
    this.userRoot = opts.skillsDir ?? this.dirs.skills
  }

  private async findSkillFile(dir: string): Promise<string | null> {
    try {
      // бывает и skill.md строчными
      const hit = (await readdir(dir)).find((n) => n.toLowerCase() === 'skill.md')
      return hit ? join(dir, hit) : null
    } catch {
      return null
    }
  }

  private async readSkillFile(file: string): Promise<Frontmatter | null> {
    try {
      const st = await stat(file)
      const sig = st.mtimeMs + ':' + st.size
      const hit = this.fileCache.get(file)
      if (hit && hit.sig === sig) return hit.parsed
      const parsed = parseFrontmatter(await readFile(file, 'utf8'))
      this.fileCache.set(file, { sig, parsed })
      return parsed
    } catch {
      return null
    }
  }

  private async skillFromFile(file: string, source: SkillSource, dirName: string): Promise<SkillInfo | null> {
    const parsed = await this.readSkillFile(file)
    if (!parsed) return null
    const f = parsed.yamlBroken ? {} : parsed.fields
    // описание показываем авторское (щадящий разбор вытащит его и из сломанного YAML), а то, что увидит Claude, — отдельно
    const authored = typeof parsed.fields.description === 'string' ? parsed.fields.description : ''
    const fName = (f as Record<string, unknown>).name
    const name = typeof fName === 'string' && fName.trim() ? fName.trim() : dirName
    const userInvocable = (f as Record<string, unknown>)['user-invocable']
    const skill: SkillInfo = {
      name,
      source,
      description: authored,
      file,
      manualOnly: asBool((f as Record<string, unknown>)['disable-model-invocation']),
      modelOnly: userInvocable !== undefined && !asBool(userInvocable),
      problems: parsed.problems.slice(),
      notes: [],
      seenDescription: null,
      seenGuessed: false,
      inSession: null,
    }
    if (parsed.fieldProblems.length) this.fieldProblems.set(skill, parsed.fieldProblems)
    if (parsed.yamlBroken) {
      skill.seenDescription = fallbackDescription(parsed.body)
      skill.seenGuessed = true
      const pn = parsed.fields.name
      if (typeof pn === 'string' && pn.trim() && pn.trim() !== dirName) {
        skill.notes.push(t('из-за ошибки во frontmatter Claude зовёт скил по имени папки «{dir}», а не «{name}»', { dir: dirName, name: pn.trim() }))
      }
    } else if (!authored.trim()) {
      skill.problems.push(t('нет поля description — Claude не знает, когда вызывать скил'))
      skill.seenDescription = fallbackDescription(parsed.body)
      skill.seenGuessed = true
    }
    if (authored.length > DESCRIPTION_LIMIT) {
      skill.notes.push(t('описание длиннее {limit} знаков ({n}) — это предел по спецификации Agent Skills', { limit: DESCRIPTION_LIMIT, n: authored.length }))
    }
    return skill
  }

  private async scanSkillRoot(root: string, source: SkillSource): Promise<SkillInfo[]> {
    const out: SkillInfo[] = []
    let entries
    try {
      entries = await readdir(root, { withFileTypes: true })
    } catch {
      return out
    }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue
      if (!e.isDirectory() && !e.isSymbolicLink()) continue
      const file = await this.findSkillFile(join(root, e.name))
      if (!file) continue
      const s = await this.skillFromFile(file, source, e.name)
      if (s) out.push(s)
    }
    return out
  }

  /** Скилы claude.ai: <skills>/synced/<бакет>/manifest.json + папки скилов рядом. */
  private async scanClaudeAi(root: string): Promise<SkillInfo[]> {
    const out: SkillInfo[] = []
    const syncedRoot = join(root, 'synced')
    let buckets
    try {
      buckets = await readdir(syncedRoot, { withFileTypes: true })
    } catch {
      return out
    }
    for (const b of buckets) {
      if (!b.isDirectory() || b.name.startsWith('.')) continue
      const bucket = join(syncedRoot, b.name)
      let manifest: { skills?: { name?: string; skillId?: string; description?: string; source?: string }[] }
      try {
        manifest = JSON.parse(await readFile(join(bucket, 'manifest.json'), 'utf8'))
      } catch {
        continue
      }
      for (const m of manifest.skills || []) {
        if (!m || !m.name) continue
        const file = await this.findSkillFile(join(bucket, m.skillId || m.name))
        const fromFile = file ? await this.skillFromFile(file, 'claudeai', m.name) : null
        out.push({
          name: CLAUDEAI_PREFIX + m.name,
          source: 'claudeai',
          description: String(m.description || fromFile?.description || ''),
          file,
          manualOnly: fromFile ? fromFile.manualOnly : false,
          modelOnly: fromFile ? fromFile.modelOnly : false,
          // чужие скилы не линтуем: править их пользователь всё равно не может
          problems: [],
          notes: [],
          seenDescription: null,
          seenGuessed: false,
          inSession: null,
          origin: m.source === 'anthropic' ? 'Anthropic' : m.source === 'anthropic-example' ? t('Anthropic (пример)') : m.source || '',
        })
      }
    }
    return out
  }

  /**
   * Дочитывает журнал с места, где остановились в прошлый раз. Смещение двигается только до
   * последнего перевода строки, хвост держится Buffer'ом, чтобы не резать UTF-8 пополам.
   * Чтение асинхронное кусками — первый проход по большому журналу не блокирует поиск.
   */
  private async updateTranscript(file: string, size: number): Promise<Transcript> {
    let t = this.transcripts.get(file)
    if (!t || size < t.offset) {
      t = { offset: 0, rest: Buffer.alloc(0), listing: null, at: null, version: null }
      this.transcripts.set(file, t)
    }
    if (size === t.offset) return t
    let fh
    try {
      fh = await open(file, 'r')
    } catch {
      return t
    }
    try {
      while (t.offset < size) {
        const len = Math.min(READ_CHUNK, size - t.offset)
        const buf = Buffer.alloc(len)
        const { bytesRead } = await fh.read(buf, 0, len, t.offset)
        if (bytesRead <= 0) break
        t.offset += bytesRead
        const data = t.rest.length ? Buffer.concat([t.rest, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead)
        const nl = data.lastIndexOf(0x0a)
        if (nl < 0) {
          t.rest = Buffer.from(data)
          continue
        }
        t.rest = Buffer.from(data.subarray(nl + 1))
        const text = data.subarray(0, nl).toString('utf8')
        if (!text.includes('"skill_listing"')) continue
        for (const line of text.split('\n')) if (line.includes('"skill_listing"')) applyListingLine(t, line)
      }
    } finally {
      await fh.close()
    }
    return t
  }

  /** Листинг из самого свежего журнала папок (slug без учёта регистра: C--Users и c--Users — одна папка). */
  private async readSessionListing(folders: string[]) {
    let names: string[]
    try {
      names = await readdir(this.dirs.projects)
    } catch {
      return null
    }
    const want = new Set(folders.map((f) => f.replace(/[^A-Za-z0-9]/g, '-').toLowerCase()))
    const files: { file: string; size: number; mtimeMs: number }[] = []
    for (const dir of names.filter((n) => want.has(n.toLowerCase())).map((n) => join(this.dirs.projects, n))) {
      let list: string[]
      try {
        list = await readdir(dir)
      } catch {
        continue
      }
      for (const n of list) {
        if (!n.endsWith('.jsonl')) continue
        const p = join(dir, n)
        try {
          const st = await stat(p)
          files.push({ file: p, size: st.size, mtimeMs: st.mtimeMs })
        } catch {
          // файл успели удалить
        }
      }
    }
    files.sort((a, b) => b.mtimeMs - a.mtimeMs)
    const probe = files.slice(0, TRANSCRIPT_PROBE)
    for (const key of this.transcripts.keys()) if (!probe.some((f) => f.file === key)) this.transcripts.delete(key)
    for (const f of probe) {
      const t = await this.updateTranscript(f.file, f.size)
      if (t.listing && t.listing.size) return { file: f.file, at: t.at, version: t.version, listing: t.listing }
    }
    return null
  }

  async collect(opts: { folders?: string[]; includeBuiltin?: boolean; home?: string } = {}): Promise<SkillsSnapshot> {
    const folders = opts.folders?.length ? opts.folders : opts.home ? [opts.home] : []
    const byName = new Map<string, SkillInfo>()
    const add = (s: SkillInfo) => {
      if (!byName.has(s.name)) byName.set(s.name, s)
    }
    for (const s of await this.scanSkillRoot(this.userRoot, 'user')) add(s)
    for (const folder of folders) {
      const root = join(folder, '.claude', 'skills')
      // при открытом домашнем каталоге это та же папка, что и личные скилы
      if (await samePath(root, this.userRoot)) continue
      for (const s of await this.scanSkillRoot(root, 'project')) add(s)
    }
    for (const s of await this.scanClaudeAi(this.userRoot)) add(s)

    const session = await this.readSessionListing(folders)
    const includeBuiltin = opts.includeBuiltin !== false
    if (session) {
      for (const s of byName.values()) {
        if (!session.listing.has(s.name)) {
          s.inSession = false
          // скил с disable-model-invocation в листинг не попадает — модель о нём не знает
          if (!s.manualOnly) s.notes.push(t('последняя сессия этой папки скила не видела — создан позже, или Claude Code его не принял'))
          continue
        }
        s.inSession = true
        const seen = session.listing.get(s.name) || ''
        const seenN = norm(seen)
        const authN = norm(s.description)
        if (seenN === authN) {
          // Claude видит ровно авторское описание: если линт счёл YAML сломанным, прав Claude Code
          const fp = s.seenGuessed ? this.fieldProblems.get(s) : undefined
          if (fp) s.problems = s.problems.filter((p) => !fp.includes(p))
          s.seenDescription = null
          s.seenGuessed = false
          continue
        }
        if (s.seenGuessed) {
          // вместо догадки — то, что Claude Code записал в журнал
          s.seenDescription = seen
          s.seenGuessed = false
          continue
        }
        const head = seenN.replace(/(\.\.\.|…)$/, '').trim()
        if (head && authN.startsWith(head)) {
          s.notes.push(t('Claude видит описание обрезанным: {n} из {total} знаков', { n: head.length, total: authN.length }))
          continue
        }
        if (s.source !== 'claudeai') s.problems.push(t('Claude видит не то описание, что в SKILL.md'))
        s.seenDescription = seen
      }
      if (includeBuiltin) {
        for (const [name, desc] of session.listing) {
          if (byName.has(name)) continue
          // удалённый с диска личный скил до конца сессии будет числиться «встроенным»
          const source: SkillSource = !name.includes(':') ? 'builtin' : name.startsWith(CLAUDEAI_PREFIX) ? 'claudeai' : 'plugin'
          byName.set(name, {
            name,
            source,
            description: desc,
            file: null,
            manualOnly: false,
            modelOnly: false,
            problems: [],
            notes: [],
            seenDescription: null,
            seenGuessed: false,
            inSession: true,
          })
        }
      }
    }

    const order = Object.keys(SKILL_SOURCES)
    const skills = [...byName.values()].sort((a, b) => order.indexOf(a.source) - order.indexOf(b.source) || a.name.localeCompare(b.name))
    const counts = { count: skills.length, problems: 0, user: 0, project: 0, claudeai: 0, plugin: 0, builtin: 0 } as SkillCounts
    for (const s of skills) {
      counts[s.source]++
      if (s.problems.length) counts.problems++
    }
    return {
      skills,
      counts,
      folders,
      userRoot: this.userRoot,
      session: session ? { file: session.file, at: session.at, version: session.version, size: session.listing.size } : null,
      builtinIncluded: includeBuiltin,
    }
  }
}

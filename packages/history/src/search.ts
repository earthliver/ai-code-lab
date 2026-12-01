import type { SearchGroup, SearchHit, SearchRequest, SearchResult, SearchScope } from '@efpat/shared/history'
import { t } from '@efpat/shared/i18n'
import type { IndexStore } from './store'

export type { Facet, SearchGroup, SearchHit, SearchRequest, SearchResult, SearchScope } from '@efpat/shared/history'

export interface SearchOptions extends SearchRequest {
  /** ключи живых сессий (для is:live) */
  live?: string[]
  now?: number
}
import type { UserStore } from './userdb'
import { IN_KINDS, parseDateRange, parseQuery, positiveLeaves, type FieldFilter, type Leaf, type Node, type ParsedQuery } from './query'
import { makeSnippet } from './snippet'
import { sessionsByKeys } from './sessions'
import { stem, WORD } from './text'

const SCOPE_KINDS: Record<SearchScope, string[] | null> = {
  all: null,
  prompts: ['prompt', 'queued_prompt'],
  answers: ['answer'],
  tools: ['tool_call', 'tool_result'],
  commands: ['command', 'command_output', 'bash'],
  plans: ['plan'],
}

const KIND_WEIGHT: Record<string, number> = {
  title: 3,
  prompt: 2,
  queued_prompt: 2,
  user_choice: 1.8,
  plan: 1.5,
  answer: 1.2,
  subagent_answer: 1.1,
  subagent_prompt: 1,
  command: 1,
  bash: 1,
  tool_call: 0.9,
  compact_summary: 0.7,
  thinking: 0.6,
  system: 0.5,
  tool_result: 0.5,
  command_output: 0.4,
  api_error: 0.4,
  interrupt: 0.2,
}
const WEIGHT_SQL = `CASE msg.kind ${Object.entries(KIND_WEIGHT)
  .map(([k, w]) => `WHEN '${k}' THEN ${w}`)
  .join(' ')} ELSE 0.5 END`

const MAX_CANDIDATES = 5000

const q = (s: string) => `"${s.replace(/"/g, '""')}"`

interface Compiled {
  fts: string | null
  conds: string[]
  params: unknown[]
}

/** Лист → выражение FTS5 (null — лист не выражается через fts, например подстрока). */
function ftsLeaf(l: Leaf, o: SearchOptions): string | null {
  const toks = l.v.match(WORD) ?? []
  if (!toks.length) return null
  switch (l.t) {
    case 'word': {
      if (toks.length > 1) return o.wholeWords ? q(toks.join(' ')) : `${q(toks.join(' '))}*`
      const w = toks[0]!
      if (w.length <= 2 || o.wholeWords) return q(w)
      if (o.morphology === false) return `${q(w)}*`
      const s = stem(w)
      return s !== w ? `(${q(w)}* OR ${q(s)}*)` : `${q(w)}*`
    }
    case 'phrase':
      return q(toks.join(' '))
    case 'prefix':
      return `${q(toks.join(' '))}*`
    case 'cmd':
      return `text : ${q(toks.join(' '))}*`
    case 'sub':
      return null
  }
}

const pure = (n: Node): boolean => (n.t === 'and' || n.t === 'or' ? n.c.every(pure) : n.t !== 'sub')

/** Узел без отрицаний → выражение FTS5 (null, если не выражается). */
function ftsExpr(n: Node, o: SearchOptions): string | null {
  if (n.t === 'and') {
    const pos = n.c.filter((c) => !c.neg).map((c) => ftsExpr(c, o))
    const neg = n.c.filter((c) => c.neg).map((c) => ftsExpr({ ...c, neg: false }, o))
    if (!pos.length || pos.some((x) => x === null) || neg.some((x) => x === null)) return null
    let e = pos.length > 1 ? `(${pos.join(' AND ')})` : pos[0]!
    for (const x of neg) e = `(${e} NOT ${x})`
    return e
  }
  if (n.t === 'or') {
    if (n.c.some((c) => c.neg)) return null
    const parts = n.c.map((c) => ftsExpr(c, o))
    return parts.some((x) => x === null) ? null : `(${parts.join(' OR ')})`
  }
  return n.neg ? null : ftsLeaf(n, o)
}

/** Узел → условие SQL над msg.id (общий путь: подстроки, отрицания без положительной части). */
function sqlCond(n: Node, o: SearchOptions, params: unknown[]): string {
  let c: string
  if (n.t === 'and' || n.t === 'or') c = `(${n.c.map((x) => sqlCond(x, o, params)).join(n.t === 'and' ? ' AND ' : ' OR ')})`
  else if (n.t === 'sub') {
    if (n.v.length >= 3) {
      c = 'msg.id IN (SELECT rowid FROM fts_tri WHERE fts_tri MATCH ?)'
      params.push(q(n.v))
    } else {
      c = 'instr(lower(msg.body), ?) > 0'
      params.push(n.v)
    }
  } else {
    const e = ftsLeaf(n, o)
    if (!e) c = '1'
    else {
      c = 'msg.id IN (SELECT rowid FROM fts WHERE fts MATCH ?)'
      params.push(e)
    }
  }
  return n.neg ? `NOT ${c}` : c
}

function compileText(root: Node | null, o: SearchOptions): Compiled {
  const out: Compiled = { fts: null, conds: [], params: [] }
  if (!root) return out
  if (pure(root) && !root.neg) {
    const e = ftsExpr(root, o)
    if (e) {
      out.fts = e
      return out
    }
  }
  // «и» верхнего уровня: чистые положительные части — в одно выражение FTS (оно даёт bm25), остальное — условиями
  const kids = root.t === 'and' && !root.neg ? root.c : [root]
  const ftsParts: string[] = []
  for (const k of kids) {
    const e = !k.neg && pure(k) ? ftsExpr(k, o) : null
    if (e) ftsParts.push(e)
    else out.conds.push(sqlCond(k, o, out.params))
  }
  if (ftsParts.length) out.fts = ftsParts.length > 1 ? `(${ftsParts.join(' AND ')})` : ftsParts[0]!
  return out
}

/** Поля запроса → условия SQL (msg и сессия s). */
function compileFilters(filters: FieldFilter[], o: SearchOptions, hasUser: boolean, root: Node | null, errors: string[]): { conds: string[]; params: unknown[] } {
  const conds: string[] = []
  const params: unknown[] = []
  const like = (v: string) => `%${v.replace(/[%_]/g, (m) => `\\${m}`)}%`
  const add = (f: FieldFilter, c: string, ...p: unknown[]) => {
    conds.push(f.neg ? `NOT (${c})` : c)
    params.push(...p)
  }
  const kindsOf = (v: string) => IN_KINDS[v.toLowerCase()]
  // поля одного вида складываются через «или» (in:prompt in:answer — оба вида)
  const inPos = filters.filter((f) => f.field === 'in' && !f.neg)
  if (inPos.length) {
    const kinds = new Set<string>()
    let subagents = false
    for (const f of inPos) {
      const k = kindsOf(f.value)
      if (!k) errors.push(t('Неизвестная область in:{v}', { v: f.value }))
      else k.forEach((x) => kinds.add(x))
      if (/^(subagent|субагент)$/i.test(f.value)) subagents = true // i18n-ignore синтаксис запроса
    }
    if (kinds.size || subagents) {
      const list = [...kinds]
      conds.push(`(msg.kind IN (${list.map(() => '?').join(',') || "''"})${subagents ? " OR msg.agent_id != ''" : ''})`)
      params.push(...list)
    }
  }
  for (const f of filters) {
    const v = f.value
    switch (f.field) {
      case 'in':
        if (f.neg) {
          const k = kindsOf(v)
          if (k) add(f, `msg.kind IN (${k.map(() => '?').join(',')})`, ...k)
        }
        break
      case 'tool':
        // части имени по порядку: tool:mcp__jira* находит mcp__mcp-atlassian__jira_search, tool:edit — Edit и MultiEdit
        add(f, 'lower(msg.tool) GLOB ?', `*${v.toLowerCase().split(/\*|__/).filter(Boolean).map((x) => x.replace(/[[\]?]/g, '')).join('*')}*`)
        break
      case 'model':
        add(f, 'msg.model LIKE ? ESCAPE \'\\\'', like(v))
        break
      case 'agent':
        add(f, "msg.agent_id != '' AND EXISTS (SELECT 1 FROM subagent sa WHERE sa.session = msg.session AND sa.agent_id = msg.agent_id AND (sa.agent_type LIKE ? ESCAPE '\\' OR sa.description LIKE ? ESCAPE '\\'))", like(v), like(v))
        break
      case 'is': {
        const x = v.toLowerCase()
        // русские значения is: — часть языка запросов, не переводятся
        if (x === 'error' || x === 'ошибка') add(f, '(msg.flags & 1) = 1') // i18n-ignore
        else if (x === 'interrupted' || x === 'прервано') add(f, "(msg.kind = 'interrupt' OR (msg.flags & 2) = 2)") // i18n-ignore
        else if ((x === 'starred' || x === 'звезда') && hasUser) // i18n-ignore
          add(f, '(EXISTS (SELECT 1 FROM u.msg_star ms WHERE ms.session = msg.session AND ms.uuid = msg.uuid AND ms.block = msg.block) OR EXISTS (SELECT 1 FROM u.session_note sn WHERE sn.session = msg.session AND sn.starred = 1))')
        else if (x === 'live' || x === 'живая') { // i18n-ignore
          const live = o.live ?? []
          add(f, live.length ? `msg.session IN (${live.map(() => '?').join(',')})` : '0', ...live)
        } else if (x === 'subagent' || x === 'субагент') add(f, "msg.agent_id != ''") // i18n-ignore
        else errors.push(t('Неизвестный признак is:{v}', { v }))
        break
      }
      case 'after':
      case 'before':
      case 'date': {
        const r = parseDateRange(v, o.now ? new Date(o.now) : new Date())
        if (!r) {
          errors.push(t('Не понял дату {field}:{v}', { field: f.field, v }))
          break
        }
        if (f.field === 'after') add(f, 'msg.ts >= ?', r[0])
        else if (f.field === 'before') add(f, 'msg.ts < ?', r[0])
        else add(f, 'msg.ts >= ? AND msg.ts < ?', r[0], r[1])
        break
      }
      case 'project':
        add(f, "s.project LIKE ? ESCAPE '\\'", like(v))
        break
      case 'session':
        add(f, '(s.key LIKE ? OR s.native_id LIKE ?)', `%${v}%`, `${v}%`)
        break
      case 'branch':
        add(f, "s.branch LIKE ? ESCAPE '\\'", like(v))
        break
      case 'file':
        add(f, "EXISTS (SELECT 1 FROM file_touch ft WHERE ft.session = msg.session AND ft.path LIKE ? ESCAPE '\\')", like(v))
        break
      case 'tag':
        if (hasUser) add(f, 'EXISTS (SELECT 1 FROM u.session_tag st JOIN u.tag t ON t.id = st.tag_id WHERE st.session = msg.session AND t.name = ?)', v)
        break
      case 'title':
        add(
          f,
          hasUser
            ? "(s.title LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM u.session_note sn WHERE sn.session = msg.session AND sn.title LIKE ? ESCAPE '\\'))"
            : "s.title LIKE ? ESCAPE '\\'",
          ...(hasUser ? [like(v), like(v)] : [like(v)]),
        )
        break
      case 'source':
        add(f, 's.source = ?', v.toLowerCase())
        break
      case 'entry':
        add(f, "s.entrypoint LIKE ? ESCAPE '\\'", like(v))
        break
      case 'has': {
        const x = v.toLowerCase()
        const col: Record<string, string> = {
          subagents: 's.n_subagents > 0',
          субагенты: 's.n_subagents > 0', // i18n-ignore синтаксис запроса
          error: 's.n_errors > 0',
          errors: 's.n_errors > 0',
          ошибки: 's.n_errors > 0', // i18n-ignore
          interrupted: 's.n_interrupts > 0',
          plan: 's.plan_path IS NOT NULL',
          план: 's.plan_path IS NOT NULL', // i18n-ignore
          compaction: 's.n_compactions > 0',
          сжатие: 's.n_compactions > 0', // i18n-ignore
          pr: 's.pr_url IS NOT NULL',
        }
        if (col[x]) add(f, col[x]!)
        else errors.push(t('Неизвестное has:{v}', { v }))
        break
      }
    }
  }
  // cmd: — только команды оболочки
  const hasCmd = (n: Node | null): boolean => !!n && (n.t === 'cmd' ? !n.neg : n.t === 'and' ? n.c.some(hasCmd) : false)
  if (hasCmd(root)) conds.push("msg.kind = 'tool_call' AND msg.tool IN ('Bash', 'PowerShell')")
  const scope = SCOPE_KINDS[o.scope ?? 'all']
  if (scope) {
    conds.push(`msg.kind IN (${scope.map(() => '?').join(',')})`)
    params.push(...scope)
  }
  return { conds, params }
}

/** Регулярное выражение для REGEXP (регистрируется один раз на соединение). */
const regexCache = new Map<string, RegExp>()
function ensureRegexp(store: IndexStore): void {
  const db = store.db as unknown as { __efpatRegexp?: boolean; function: (name: string, opts: object, fn: (...a: unknown[]) => unknown) => void }
  if (db.__efpatRegexp) return
  db.function('regexp', { deterministic: true }, (pattern: unknown, text: unknown) => {
    const p = String(pattern)
    let re = regexCache.get(p)
    if (!re) {
      const m = /^\/(.*)\/([a-z]*)$/s.exec(p)
      re = m ? new RegExp(m[1]!, m[2]) : new RegExp(p, 'i')
      if (regexCache.size > 50) regexCache.clear()
      regexCache.set(p, re)
    }
    return re.test(String(text ?? '')) ? 1 : 0
  })
  db.__efpatRegexp = true
}

interface Candidate {
  id: number
  session: string
  kind: string
  ts: number
  tool: string | null
  model: string | null
  project: string | null
  score: number
}

/** Поиск по истории: совпадения сгруппированы по сессиям, с фасетами и сниппетами. */
export function search(store: IndexStore, user: UserStore | null, opts: SearchOptions): SearchResult {
  const t0 = performance.now()
  const parsed: ParsedQuery = parseQuery(opts.query)
  const errors = [...parsed.errors]
  const hasUser = !!user && attachUser(store, user)
  const text = compileText(parsed.root, opts)
  const filt = compileFilters(parsed.filters, opts, hasUser, parsed.root, errors)
  const conds = [...text.conds, ...filt.conds]
  const params: unknown[] = [...text.params, ...filt.params]
  if (parsed.regex) {
    ensureRegexp(store)
    conds.push('msg.body REGEXP ?')
    params.push(`/${parsed.regex.source}/${parsed.regex.flags}`)
  }
  const sort = opts.sort ?? parsed.sort ?? (text.fts ? 'rel' : 'new')
  const now = opts.now ?? Date.now()
  const recency = `(1.0 + 0.5 / (1.0 + max(0, ${now} - msg.ts) / 2592000000.0))`
  const star = hasUser ? '(CASE WHEN EXISTS (SELECT 1 FROM u.msg_star ms WHERE ms.session = msg.session AND ms.uuid = msg.uuid AND ms.block = msg.block) THEN 1.3 ELSE 1.0 END)' : '1.0'
  const scoreSql = text.fts ? `(-bm25(fts, 1.0, 0.6, 0.8)) * ${WEIGHT_SQL} * ${recency} * ${star}` : `${WEIGHT_SQL} * ${recency}`
  // CROSS JOIN закрепляет порядок: сначала совпадения FTS, потом фильтры (иначе планировщик может
  // пойти по индексу вида и вычислять MATCH для каждой строки — 12 с вместо 20 мс)
  const from = text.fts ? 'fts CROSS JOIN msg ON msg.id = fts.rowid CROSS JOIN session s ON s.key = msg.session' : 'msg JOIN session s ON s.key = msg.session'
  const where = [text.fts ? 'fts MATCH ?' : '', ...conds].filter(Boolean)
  const allParams = text.fts ? [text.fts, ...params] : params
  const order = sort === 'rel' ? 'score DESC' : sort === 'old' ? 'msg.ts ASC' : 'msg.ts DESC'
  const empty: SearchResult = { total: 0, sessions: 0, capped: false, groups: [], facets: { kind: [], project: [], tool: [], model: [], month: [] }, ms: 0, errors, leaves: [] }
  if (!text.fts && !conds.length) return { ...empty, ms: performance.now() - t0 }
  let cands: Candidate[]
  try {
    cands = store.db
      .prepare(
        `SELECT msg.id AS id, msg.session AS session, msg.kind AS kind, msg.ts AS ts, msg.tool AS tool, msg.model AS model, s.project AS project, ${scoreSql} AS score
         FROM ${from} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY ${order} LIMIT ${MAX_CANDIDATES}`,
      )
      .all(...(allParams as never[])) as unknown as Candidate[]
  } catch (e) {
    errors.push(t('Не удалось выполнить запрос: {error}', { error: (e as Error).message }))
    return { ...empty, ms: performance.now() - t0 }
  }
  let total = cands.length
  let sessions = new Set(cands.map((c) => c.session)).size
  const capped = cands.length >= MAX_CANDIDATES
  if (capped) {
    const r = store.db
      .prepare(`SELECT count(*) AS n, count(DISTINCT msg.session) AS s FROM ${from} ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`)
      .get(...(allParams as never[])) as { n: number; s: number }
    total = r.n
    sessions = r.s
  }

  // группы: сессии по лучшему совпадению (или по дате)
  const groupsMap = new Map<string, { best: number; ts: number; items: Candidate[] }>()
  for (const c of cands) {
    const g = groupsMap.get(c.session) ?? { best: -Infinity, ts: 0, items: [] }
    g.best = Math.max(g.best, c.score)
    g.ts = Math.max(g.ts, c.ts)
    g.items.push(c)
    groupsMap.set(c.session, g)
  }
  const ordered = [...groupsMap.entries()]
  if (sort === 'rel') ordered.sort((a, b) => b[1].best - a[1].best)
  else if (sort === 'old') ordered.sort((a, b) => Math.min(...a[1].items.map((x) => x.ts)) - Math.min(...b[1].items.map((x) => x.ts)))
  else ordered.sort((a, b) => b[1].ts - a[1].ts)
  const page = ordered.slice(0, opts.limit ?? 50)
  const per = opts.hitsPerSession ?? 3
  const shownIds = page.flatMap(([, g]) => g.items.slice(0, per).map((c) => c.id))
  const details = new Map<number, Record<string, unknown>>()
  for (let i = 0; i < shownIds.length; i += 500) {
    const part = shownIds.slice(i, i + 500)
    for (const r of store.db.prepare(`SELECT id, uuid, block, kind, ts, tool, model, agent_id, flags, body FROM msg WHERE id IN (${part.map(() => '?').join(',')})`).all(...part) as Record<string, unknown>[])
      details.set(r.id as number, r)
  }
  const leaves = positiveLeaves(parsed.root)
  const metas = sessionsByKeys(store, user, page.map(([k]) => k))
  const groups: SearchGroup[] = []
  for (const [key, g] of page) {
    const meta = metas.get(key)
    if (!meta) continue
    groups.push({
      session: meta,
      score: g.best,
      matches: g.items.length,
      hits: g.items.slice(0, per).map((c) => {
        const d = details.get(c.id)!
        return {
          id: c.id,
          uuid: String(d.uuid),
          block: Number(d.block),
          kind: c.kind,
          ts: c.ts,
          tool: c.tool,
          model: c.model,
          agentId: String(d.agent_id ?? ''),
          flags: Number(d.flags),
          score: c.score,
          snippet: makeSnippet(String(d.body ?? ''), leaves, 240, { wholeWords: opts.wholeWords }),
        }
      }),
    })
  }

  const count = (key: (c: Candidate) => string | null) => {
    const m = new Map<string, number>()
    for (const c of cands) {
      const k = key(c)
      if (k) m.set(k, (m.get(k) ?? 0) + 1)
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([value, n]) => ({ value, count: n }))
  }
  const month = (ts: number) => {
    const d = new Date(ts)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
  }
  return {
    total,
    sessions,
    capped,
    groups,
    facets: {
      kind: count((c) => c.kind),
      project: count((c) => c.project),
      tool: count((c) => c.tool),
      model: count((c) => c.model),
      month: count((c) => (c.ts ? month(c.ts) : null)).sort((a, b) => b.value.localeCompare(a.value)),
    },
    ms: performance.now() - t0,
    errors,
    leaves,
  }
}

/** user.db подключается к соединению индекса как схема u (только чтение из запросов поиска). */
const attached = new WeakSet<object>()
export function attachUser(store: IndexStore, user: UserStore): boolean {
  if (attached.has(store.db)) return true
  try {
    store.db.prepare('ATTACH DATABASE ? AS u').run(user.path)
    attached.add(store.db)
    return true
  } catch {
    return false
  }
}

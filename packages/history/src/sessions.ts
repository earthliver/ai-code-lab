import type { FeedItem, ProjectInfo, SessionMeta, SubagentRow } from '@efpat/shared/history'
import { t } from '@efpat/shared/i18n'
import type { IndexStore } from './store'

export type { FeedItem, ProjectInfo, SessionMeta, SubagentRow }
import type { UserStore } from './userdb'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>

export function toMeta(r: Row, user?: { title: string | null; note: string | null; starred: boolean; tags: string[] }): SessionMeta {
  return {
    key: r.key,
    nativeId: r.native_id,
    source: r.source,
    historyOnly: !!r.history_only,
    project: r.project,
    cwd: r.cwd,
    title: user?.title || r.title || t('Без названия'),
    aiTitle: r.ai_title,
    firstPrompt: r.first_prompt,
    startedAt: r.started_at,
    updatedAt: r.updated_at,
    version: r.version,
    entrypoint: r.entrypoint,
    branch: r.branch,
    models: r.models ? String(r.models).split(',') : [],
    nPrompts: r.n_prompts,
    nAnswers: r.n_answers,
    nTools: r.n_tools,
    nSubagents: r.n_subagents,
    nErrors: r.n_errors,
    nInterrupts: r.n_interrupts,
    nCompactions: r.n_compactions,
    tokensIn: r.tokens_in,
    tokensOut: r.tokens_out,
    tokensCacheRead: r.tokens_cache_read,
    tokensCacheWrite: r.tokens_cache_write,
    costUsd: r.cost_usd,
    prUrl: r.pr_url,
    planPath: r.plan_path,
    sizeBytes: r.size_bytes,
    indexed: !!r.indexed,
    account: r.account ?? null,
    starred: !!user?.starred,
    tags: user?.tags ?? [],
    note: user?.note ?? null,
    renamed: !!user?.title,
  }
}

export function sessionsByKeys(store: IndexStore, user: UserStore | null, keys: string[]): Map<string, SessionMeta> {
  const out = new Map<string, SessionMeta>()
  if (!keys.length) return out
  const rows: Row[] = []
  for (let i = 0; i < keys.length; i += 500) {
    const part = keys.slice(i, i + 500)
    rows.push(...(store.db.prepare(`SELECT * FROM session WHERE key IN (${part.map(() => '?').join(',')})`).all(...part) as Row[]))
  }
  const ud = user?.forSessions(keys) ?? new Map()
  for (const r of rows) out.set(r.key, toMeta(r, ud.get(r.key)))
  return out
}

/** Сессия ИИ, трогавшая файл (для «Хронологии» в проводнике). */
export interface FileSessionTouch {
  key: string
  title: string
  project: string | null
  /** последнее касание, мс */
  ts: number
  /** инструменты, которыми трогали файл (Edit, Write, Read…) */
  tools: string[]
  /** сколько раз */
  n: number
}

/**
 * Сессии, которые трогали файл, — новые сверху. Путь в журналах бывает в любом регистре и с любыми слэшами,
 * поэтому сравнение — без учёта того и другого. Чтение (Read) по умолчанию не считается: CLAUDE.md и README
 * читают сотни сессий, а в хронологии важны правки.
 */
export function sessionsForFile(store: IndexStore, user: UserStore | null, path: string, o: { limit?: number; includeReads?: boolean } = {}): FileSessionTouch[] {
  const norm = path.replace(/\//g, '\\').toLowerCase()
  const rows = store.db
    .prepare(
      `SELECT session, group_concat(DISTINCT tool) AS tools, max(last_ts) AS ts, sum(n) AS n
       FROM file_touch
       WHERE lower(replace(path, '/', '\\')) = ? ${o.includeReads ? '' : "AND tool != 'Read'"}
       GROUP BY session ORDER BY ts DESC LIMIT ?`,
    )
    .all(norm, o.limit ?? 50) as { session: string; tools: string; ts: number; n: number }[]
  const meta = sessionsByKeys(store, user, rows.map((r) => r.session))
  return rows.map((r) => {
    const m = meta.get(r.session)
    return { key: r.session, title: m?.title ?? r.session, project: m?.project ?? null, ts: r.ts, tools: String(r.tools ?? '').split(',').filter(Boolean), n: r.n }
  })
}

export interface ListSessionsOptions {
  project?: string
  /** подстрока заголовка/первого запроса (мгновенный фильтр панели) */
  filter?: string
  starredOnly?: boolean
  tag?: string
  limit?: number
  offset?: number
  includePlans?: boolean
}

/** Сессии по дате изменения — для панели «История». */
export function listSessions(store: IndexStore, user: UserStore | null, o: ListSessionsOptions = {}): { total: number; sessions: SessionMeta[] } {
  const where: string[] = []
  const params: (string | number)[] = []
  if (!o.includePlans) where.push("source != 'plan'")
  if (o.project) {
    where.push('project = ?')
    params.push(o.project)
  }
  if (o.filter?.trim()) {
    where.push('(title LIKE ? OR first_prompt LIKE ? OR project LIKE ?)')
    const f = `%${o.filter.trim()}%`
    params.push(f, f, f)
  }
  let keys: string[] | null = null
  if (user && (o.starredOnly || o.tag)) {
    const rows = o.tag
      ? (user.db.prepare('SELECT st.session AS s FROM session_tag st JOIN tag t ON t.id = st.tag_id WHERE t.name = ?').all(o.tag) as { s: string }[])
      : (user.db.prepare('SELECT session AS s FROM session_note WHERE starred = 1').all() as { s: string }[])
    keys = rows.map((r) => r.s)
    if (!keys.length) return { total: 0, sessions: [] }
    where.push(`key IN (${keys.map(() => '?').join(',')})`)
    params.push(...keys)
  }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const total = (store.db.prepare(`SELECT count(*) AS n FROM session ${w}`).get(...params) as { n: number }).n
  const rows = store.db
    .prepare(`SELECT * FROM session ${w} ORDER BY coalesce(updated_at, started_at, 0) DESC LIMIT ? OFFSET ?`)
    .all(...params, o.limit ?? 500, o.offset ?? 0) as Row[]
  const ud = user?.forSessions(rows.map((r) => r.key)) ?? new Map()
  return { total, sessions: rows.map((r) => toMeta(r, ud.get(r.key))) }
}

export function listProjects(store: IndexStore): ProjectInfo[] {
  return (store.db
    .prepare("SELECT project, count(*) AS n, max(coalesce(updated_at, 0)) AS u FROM session WHERE source != 'plan' AND project IS NOT NULL GROUP BY project ORDER BY u DESC")
    .all() as { project: string; n: number; u: number }[]).map((r) => ({ project: r.project, sessions: r.n, updatedAt: r.u }))
}

/** Лента моих запросов — новые сверху, с мгновенным фильтром по подстроке. */
export function promptFeed(store: IndexStore, o: { limit?: number; before?: number; filter?: string } = {}): FeedItem[] {
  const params: (string | number)[] = []
  let extra = ''
  if (o.before) {
    extra += ' AND m.ts < ?'
    params.push(o.before)
  }
  if (o.filter?.trim()) {
    extra += ' AND m.body LIKE ?'
    params.push(`%${o.filter.trim()}%`)
  }
  const rows = store.db
    .prepare(
      `SELECT m.id, m.session, m.uuid, m.kind, m.ts, substr(m.body, 1, 600) AS text, s.project, s.title
       FROM msg m INDEXED BY msg_kind_ts JOIN session s ON s.key = m.session
       WHERE m.kind IN ('prompt', 'queued_prompt') AND m.agent_id = ''${extra}
       ORDER BY m.ts DESC LIMIT ?`,
    )
    .all(...params, o.limit ?? 200) as Row[]
  return rows.map((r) => ({ id: r.id, session: r.session, uuid: r.uuid, kind: r.kind, ts: r.ts, text: r.text, project: r.project, title: r.title ?? '' }))
}

export function subagentsOf(store: IndexStore, session: string): SubagentRow[] {
  return (store.db.prepare('SELECT * FROM subagent WHERE session = ? ORDER BY coalesce(started_at, ended_at, 0)').all(session) as Row[]).map((r) => ({
    agentId: r.agent_id,
    toolUseId: r.tool_use_id,
    agentType: r.agent_type,
    description: r.description,
    model: r.model,
    workflow: r.workflow,
    status: r.status,
    summary: r.summary,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    hasTranscript: r.file_id != null,
  }))
}

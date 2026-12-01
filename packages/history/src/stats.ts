// Статистика по индексу истории (модуль «Статистика»): токены и стоимость — из usage (время ответа, модель, субагент),
// запросы, инструменты и активность — из msg. Стоимость — оценка по тарифам API (@efpat/shared/prices), считается
// функцией SQLite на каждую строку usage: у Haiku 5.5 тариф зависит от длины промпта одного ответа, суммой его не
// посчитать. Выполняется в отдельном потоке утилиты (stats.worker) на своём соединении только для чтения.
import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import { costOf } from '@efpat/shared/prices'
import { bucketsBetween, type StatsBucket, type StatsFilters, type StatsPoint, type StatsRequest, type StatsResult, type StatsRow, type StatsTokens } from '@efpat/shared/stats'

/** Функции SQLite для статистики — один раз на соединение. */
export function registerStatsFunctions(db: DatabaseSync): void {
  db.function('efpat_cost', { deterministic: true }, (model, input, output, cacheRead, cacheWrite) =>
    costOf(typeof model === 'string' ? model : null, { input: Number(input) || 0, output: Number(output) || 0, cacheRead: Number(cacheRead) || 0, cacheWrite: Number(cacheWrite) || 0 }),
  )
}

/** Источник сессии: Claude Code по точке входа или провайдер чата приложения. */
export const SOURCE_SQL = `CASE
  WHEN s.source = 'app' THEN coalesce(s.entrypoint, 'app')
  WHEN s.entrypoint LIKE 'claude-vscode%' THEN 'vscode'
  WHEN s.entrypoint IN ('cli', 'claude-cli') THEN 'cli'
  WHEN s.entrypoint LIKE 'sdk%' THEN 'sdk'
  ELSE 'claude' END`

const PROJECT_SQL = 'lower(coalesce(s.project, \'\'))'
const ACCOUNT_SQL = "coalesce(s.account, CASE WHEN s.source = 'claude' THEN 'claude-main' END, '')"
const COST = 'efpat_cost(u.model, u.input, u.output, u.cache_read, u.cache_write)'
const TOKENS = '(u.input + u.output + u.cache_read + u.cache_write)'

/** Корзина по времени `col` (мс) в местном времени: день, неделя (с понедельника), месяц. */
export function bucketSql(col: string, bucket: StatsBucket, tzOffsetMin: number): string {
  const tz = Math.round(Number(tzOffsetMin) || 0)
  const base = `(${col} / 1000 + ${tz * 60})`
  if (bucket === 'month') return `strftime('%Y-%m', ${base}, 'unixepoch')`
  if (bucket === 'week') return `date(${base}, 'unixepoch', '-6 days', 'weekday 1')`
  return `strftime('%Y-%m-%d', ${base}, 'unixepoch')`
}

/** Отборы по сессии (источник, проект, аккаунт) — условие и параметры. */
function sessionWhere(f: StatsFilters | undefined): { sql: string; args: SQLInputValue[] } {
  const parts: string[] = []
  const args: SQLInputValue[] = []
  const inList = (expr: string, values: string[] | undefined) => {
    if (!values?.length) return
    parts.push(`${expr} IN (${values.map(() => '?').join(', ')})`)
    args.push(...values.slice(0, 200))
  }
  inList(SOURCE_SQL, f?.sources)
  inList(PROJECT_SQL, f?.projects?.map((p) => p.toLowerCase()))
  inList(ACCOUNT_SQL, f?.accounts)
  return { sql: parts.length ? parts.join(' AND ') : '1', args }
}

const zero = (): StatsTokens => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })
const num = (v: unknown) => Number(v) || 0
const tokensOf = (r: Record<string, unknown>): StatsTokens => ({ input: num(r.input), output: num(r.output), cacheRead: num(r.cache_read), cacheWrite: num(r.cache_write) })

const SUMS = `SUM(u.input) AS input, SUM(u.output) AS output, SUM(u.cache_read) AS cache_read, SUM(u.cache_write) AS cache_write,
  SUM(${COST}) AS cost, SUM(CASE WHEN ${COST} IS NULL THEN ${TOKENS} ELSE 0 END) AS unpriced, COUNT(DISTINCT u.session) AS sessions`

/** Вся статистика периода одним вызовом. */
export function runStats(db: DatabaseSync, req: StatsRequest): StatsResult {
  const from = Math.max(0, Math.floor(req.from))
  const to = Math.floor(req.to)
  const bucket = req.bucket
  const tz = req.tzOffsetMin
  const sw = sessionWhere(req.filters)
  const models = req.filters?.models?.slice(0, 200) ?? []
  const modelSql = models.length ? `u.model IN (${models.map(() => '?').join(', ')})` : '1'
  // токены и стоимость: строки usage периода с отборами
  const uFrom = `FROM usage u JOIN session s ON s.key = u.session WHERE u.ts >= ? AND u.ts < ? AND ${sw.sql} AND ${modelSql}`
  const uArgs: SQLInputValue[] = [from, to, ...sw.args, ...models]
  // запросы и инструменты: сообщения периода (отбор по модели — только у токенов)
  const mFrom = (kinds: string) => `FROM msg m JOIN session s ON s.key = m.session WHERE m.kind IN (${kinds}) AND m.ts >= ? AND m.ts < ? AND ${sw.sql}`
  const mArgs: SQLInputValue[] = [from, to, ...sw.args]
  const all = (sql: string, args: SQLInputValue[]) => db.prepare(sql).all(...args) as Record<string, unknown>[]
  const ub = bucketSql('u.ts', bucket, tz)
  const mb = bucketSql('m.ts', bucket, tz)

  const t = all(`SELECT ${SUMS}, SUM(CASE WHEN u.agent_id <> '' THEN ${TOKENS} ELSE 0 END) AS sub ${uFrom}`, uArgs)[0] ?? {}
  const point = (r: Record<string, unknown>): StatsPoint => ({ bucket: String(r.b), key: String(r.k ?? ''), tokens: tokensOf(r), costUsd: num(r.cost) })
  const row = (r: Record<string, unknown>): StatsRow => ({ key: String(r.k ?? ''), tokens: tokensOf(r), costUsd: num(r.cost), unpricedTokens: num(r.unpriced), sessions: num(r.sessions) })
  const by = (expr: string, limit = 200) => all(`SELECT ${expr} AS k, ${SUMS} ${uFrom} GROUP BY 1 ORDER BY sum(${TOKENS}) DESC LIMIT ${limit}`, uArgs).map(row)

  const prompts = all(`SELECT ${mb} AS b, COUNT(*) AS n, COUNT(DISTINCT m.session) AS sessions ${mFrom("'prompt', 'queued_prompt'")} AND m.agent_id = '' GROUP BY 1`, mArgs)
  const answers = all(`SELECT COUNT(*) AS n ${mFrom("'answer'")}`, mArgs)[0]
  const calls = all(`SELECT coalesce(m.tool, '') AS tool, COUNT(*) AS n ${mFrom("'tool_call'")} GROUP BY 1`, mArgs)
  const errors = all(`SELECT coalesce(m.tool, '') AS tool, COUNT(*) AS n ${mFrom("'tool_result'")} AND (m.flags & 1) = 1 GROUP BY 1`, mArgs)
  const base = `(m.ts / 1000 + ${Math.round(Number(tz) || 0) * 60})`
  const heatRows = all(
    `SELECT CAST(strftime('%w', ${base}, 'unixepoch') AS INTEGER) AS wd, CAST(strftime('%H', ${base}, 'unixepoch') AS INTEGER) AS h, COUNT(*) AS n ${mFrom("'prompt', 'queued_prompt'")} AND m.agent_id = '' GROUP BY 1, 2`,
    mArgs,
  )
  const days = all(`SELECT COUNT(DISTINCT ${bucketSql('m.ts', 'day', tz)}) AS n ${mFrom("'prompt', 'queued_prompt'")} AND m.agent_id = ''`, mArgs)[0]

  const toolMap = new Map<string, { tool: string; calls: number; errors: number }>()
  for (const r of calls) toolMap.set(String(r.tool), { tool: String(r.tool), calls: num(r.n), errors: 0 })
  for (const r of errors) {
    const cur = toolMap.get(String(r.tool)) ?? { tool: String(r.tool), calls: 0, errors: 0 }
    cur.errors += num(r.n)
    toolMap.set(cur.tool, cur)
  }
  const heat = Array.from({ length: 7 }, () => new Array<number>(24).fill(0))
  // %w: 0 — воскресенье → строка 6; понедельник — 0
  for (const r of heatRows) heat[(num(r.wd) + 6) % 7]![num(r.h)]! += num(r.n)

  const topN = Math.min(100, Math.max(1, req.top ?? 20))
  const top = all(
    `SELECT u.session AS k, ${SUMS}, group_concat(DISTINCT u.model) AS models,
       ${SOURCE_SQL} AS src, s.project AS project, ${ACCOUNT_SQL} AS account, s.started_at, s.updated_at,
       coalesce(s.custom_title, s.title, s.ai_title, s.first_prompt) AS title
     ${uFrom} GROUP BY u.session ORDER BY cost IS NULL, cost DESC, sum(${TOKENS}) DESC LIMIT ${topN}`,
    uArgs,
  )
  const promptsOf = db.prepare(`SELECT COUNT(*) AS n FROM msg WHERE session = ? AND agent_id = '' AND kind IN ('prompt', 'queued_prompt') AND ts >= ? AND ts < ?`)

  // что есть за период без отборов — для полос выбора
  const fArgs: SQLInputValue[] = [from, to]
  const facet = (expr: string, limit: number) =>
    all(`SELECT ${expr} AS k FROM usage u JOIN session s ON s.key = u.session WHERE u.ts >= ? AND u.ts < ? GROUP BY 1 ORDER BY sum(${TOKENS}) DESC LIMIT ${limit}`, fArgs)
      .map((r) => String(r.k ?? ''))
      .filter(Boolean)

  return {
    buckets: bucketsBetween(from, to, bucket, tz),
    totals: {
      tokens: tokensOf(t),
      costUsd: num(t.cost),
      unpricedTokens: num(t.unpriced),
      subagentTokens: num(t.sub),
      sessions: num(t.sessions),
      prompts: prompts.reduce((n, r) => n + num(r.n), 0),
      answers: num(answers?.n),
      toolCalls: calls.reduce((n, r) => n + num(r.n), 0),
      toolErrors: errors.reduce((n, r) => n + num(r.n), 0),
      activeDays: num(days?.n),
    },
    byTimeModel: all(`SELECT ${ub} AS b, coalesce(u.model, '') AS k, ${SUMS} ${uFrom} GROUP BY 1, 2`, uArgs).map(point),
    byTimeSource: all(`SELECT ${ub} AS b, ${SOURCE_SQL} AS k, ${SUMS} ${uFrom} GROUP BY 1, 2`, uArgs).map(point),
    activity: prompts.map((r) => ({ bucket: String(r.b), prompts: num(r.n), sessions: num(r.sessions) })),
    byModel: by("coalesce(u.model, '')"),
    byProject: by(PROJECT_SQL, 100),
    bySource: by(SOURCE_SQL),
    byAccount: by(ACCOUNT_SQL),
    tools: [...toolMap.values()].filter((x) => x.tool).sort((a, b) => b.calls - a.calls).slice(0, 40),
    heat,
    top: top.map((r) => ({
      key: String(r.k),
      title: String(r.title ?? '').slice(0, 200),
      source: String(r.src ?? ''),
      project: (r.project as string | null) ?? null,
      account: (r.account as string | null) || null,
      models: r.models ? String(r.models).split(',').filter(Boolean) : [],
      startedAt: (r.started_at as number | null) ?? null,
      updatedAt: (r.updated_at as number | null) ?? null,
      prompts: num((promptsOf.get(String(r.k), from, to) as Record<string, unknown> | undefined)?.n),
      tokens: tokensOf(r),
      costUsd: num(r.cost),
    })),
    facets: {
      sources: facet(SOURCE_SQL, 50),
      projects: facet(PROJECT_SQL, 100),
      models: facet("coalesce(u.model, '')", 100),
      accounts: facet(ACCOUNT_SQL, 50),
    },
  }
}

export { zero as emptyTokens }

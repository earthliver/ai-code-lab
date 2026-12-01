// Контракт модуля «Статистика»: окно ↔ утилита истории (stats.query).
// Стоимость везде — оценка по тарифам API (@efpat/shared/prices); у моделей вне прейскуранта (Codex, Grok,
// локальные) — только токены, они считаются «без оценки».

export type StatsBucket = 'day' | 'week' | 'month'

/** Откуда сессия: Claude Code (терминал, VS Code, приложение и другие SDK) или чат приложения по провайдеру. */
export type StatsSource = 'cli' | 'vscode' | 'sdk' | 'claude' | 'anthropic-api' | 'openai-api' | 'codex-chatgpt' | 'grok-subscription' | 'local-openai' | string

export interface StatsFilters {
  sources?: string[]
  /** проекты — папки сессий в нижнем регистре */
  projects?: string[]
  models?: string[]
  accounts?: string[]
}

export interface StatsRequest {
  /** начало периода, мс (включительно) */
  from: number
  /** конец периода, мс (не включительно) */
  to: number
  bucket: StatsBucket
  /** смещение местного времени от UTC, минуты (getTimezoneOffset с обратным знаком) — день считается по-местному */
  tzOffsetMin: number
  filters?: StatsFilters
  /** сколько сессий в «Топе» (по умолчанию 20) */
  top?: number
}

export interface StatsTokens {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export const tokensTotal = (t: StatsTokens) => t.input + t.output + t.cacheRead + t.cacheWrite

/** Строка разбивки: модель, проект, источник, аккаунт. */
export interface StatsRow {
  key: string
  tokens: StatsTokens
  costUsd: number
  /** токены моделей без оценки (Codex, Grok, неизвестные) */
  unpricedTokens: number
  sessions: number
}

/** Точка ряда по времени: корзина × ключ разбивки. */
export interface StatsPoint {
  bucket: string
  key: string
  tokens: StatsTokens
  costUsd: number
}

export interface StatsTopSession {
  key: string
  title: string
  source: string
  project: string | null
  account: string | null
  models: string[]
  startedAt: number | null
  updatedAt: number | null
  /** запросов за период */
  prompts: number
  tokens: StatsTokens
  costUsd: number
}

export interface StatsResult {
  /** корзины периода по порядку (и пустые) */
  buckets: string[]
  totals: {
    tokens: StatsTokens
    costUsd: number
    unpricedTokens: number
    /** токены субагентов (из общего числа) */
    subagentTokens: number
    sessions: number
    prompts: number
    answers: number
    toolCalls: number
    toolErrors: number
    activeDays: number
  }
  byTimeModel: StatsPoint[]
  byTimeSource: StatsPoint[]
  /** запросы и сессии по корзинам */
  activity: { bucket: string; prompts: number; sessions: number }[]
  byModel: StatsRow[]
  byProject: StatsRow[]
  bySource: StatsRow[]
  byAccount: StatsRow[]
  tools: { tool: string; calls: number; errors: number }[]
  /** запросы: [день недели 0 — понедельник … 6][час 0–23] */
  heat: number[][]
  top: StatsTopSession[]
  /** что есть за период (без отборов) — для полос выбора */
  facets: { sources: string[]; projects: string[]; models: string[]; accounts: string[] }
  /** индекс ещё собирается — данные неполные */
  indexing?: boolean
}

/** Корзина момента `ms` в местном времени: «2026-11-16» (день и понедельник недели) или «2026-11». */
export function bucketOf(ms: number, bucket: StatsBucket, tzOffsetMin: number): string {
  const d = new Date(ms + tzOffsetMin * 60_000)
  if (bucket === 'month') return d.toISOString().slice(0, 7)
  if (bucket === 'week') d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7))
  return d.toISOString().slice(0, 10)
}

/** Корзины периода по порядку — общая арифметика окна и утилиты. */
export function bucketsBetween(from: number, to: number, bucket: StatsBucket, tzOffsetMin: number): string[] {
  const out: string[] = []
  const shift = tzOffsetMin * 60_000
  const d = new Date(from + shift)
  let y = d.getUTCFullYear()
  let m = d.getUTCMonth()
  let day = d.getUTCDate()
  if (bucket === 'week') {
    // понедельник недели
    const wd = (new Date(Date.UTC(y, m, day)).getUTCDay() + 6) % 7
    day -= wd
  }
  if (bucket === 'month') day = 1
  for (let i = 0; i < 2000; i++) {
    const cur = new Date(Date.UTC(y, m, day))
    if (cur.getTime() - shift >= to) break
    const iso = cur.toISOString()
    out.push(bucket === 'month' ? iso.slice(0, 7) : iso.slice(0, 10))
    if (bucket === 'day') day += 1
    else if (bucket === 'week') day += 7
    else {
      m += 1
      if (m > 11) {
        m = 0
        y += 1
      }
    }
    const n = new Date(Date.UTC(y, m, day))
    y = n.getUTCFullYear()
    m = n.getUTCMonth()
    day = n.getUTCDate()
  }
  return out
}

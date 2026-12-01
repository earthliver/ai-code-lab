// Данные вкладки «Статистика»: период, шаг, метрика и разбивка (запоминаются в окне), отборы (до перезапуска), запрос в
// утилиту истории.
import { create } from 'zustand'
import type { ProviderKind } from '@efpat/shared/agent'
import { t } from '@efpat/shared/i18n'
import type { StatsBucket, StatsFilters, StatsResult } from '@efpat/shared/stats'
import { historyCall } from '../../history/client'
import { projectName } from '../../history/format'
import { useAccounts } from '../../accounts/store'

export type Period = '7d' | '30d' | '90d' | 'year' | 'all'
export type Metric = 'cost' | 'tokens' | 'prompts' | 'sessions'
export type Split = 'model' | 'source'
export type FilterKind = keyof StatsFilters

export interface StatsView {
  period: Period
  bucket: StatsBucket
  metric: Metric
  split: Split
  filters: StatsFilters
}

const DEFAULT_BUCKET: Record<Period, StatsBucket> = { '7d': 'day', '30d': 'day', '90d': 'week', year: 'month', all: 'month' }

/** Выбор вида — между запусками окна (отборы не запоминаются: щелчок по строке лимитов ставит их заново). */
const VIEW_KEY = 'efpat.stats.view'
type SavedView = Pick<StatsView, 'period' | 'bucket' | 'metric' | 'split'>
const DEFAULT_VIEW: SavedView = { period: '30d', bucket: 'day', metric: 'cost', split: 'model' }

/** Сохранённый вид, если он из допустимых значений; иначе — по умолчанию (30 дней по дням, стоимость по моделям). */
export function parseSavedView(raw: string | null): SavedView {
  try {
    const v = JSON.parse(raw ?? 'null') as Partial<SavedView> | null
    if (!v || typeof v !== 'object') return DEFAULT_VIEW
    const pick = <T extends string>(x: unknown, ok: readonly T[], d: T): T => (ok.includes(x as T) ? (x as T) : d)
    return {
      period: pick(v.period, ['7d', '30d', '90d', 'year', 'all'] as const, DEFAULT_VIEW.period),
      bucket: pick(v.bucket, ['day', 'week', 'month'] as const, DEFAULT_VIEW.bucket),
      metric: pick(v.metric, ['cost', 'tokens', 'prompts', 'sessions'] as const, DEFAULT_VIEW.metric),
      split: pick(v.split, ['model', 'source'] as const, DEFAULT_VIEW.split),
    }
  } catch {
    return DEFAULT_VIEW
  }
}

function savedView(): SavedView {
  try {
    return parseSavedView(localStorage.getItem(VIEW_KEY))
  } catch {
    return DEFAULT_VIEW
  }
}

export const useStatsView = create<StatsView & { set: (p: Partial<StatsView>) => void }>((set) => ({
  ...savedView(),
  filters: {},
  set: (p) =>
    set((s) => {
      const next = { ...s, ...p, ...(p.period && !p.bucket ? { bucket: DEFAULT_BUCKET[p.period] } : {}) }
      try {
        localStorage.setItem(VIEW_KEY, JSON.stringify({ period: next.period, bucket: next.bucket, metric: next.metric, split: next.split } satisfies SavedView))
      } catch {
        // хранилище окна недоступно — вид останется до перезапуска
      }
      return next
    }),
}))

/** Период: с начала дня N дней назад до конца сегодняшнего дня (местное время). */
export function rangeOf(period: Period, now = Date.now()): { from: number; to: number } {
  const end = new Date(now)
  end.setHours(24, 0, 0, 0)
  const days = period === '7d' ? 7 : period === '30d' ? 30 : period === '90d' ? 90 : period === 'year' ? 365 : 0
  if (!days) return { from: 0, to: end.getTime() }
  const start = new Date(end)
  start.setDate(start.getDate() - days)
  return { from: start.getTime(), to: end.getTime() }
}

/** Что показать во вкладке: статистика истории. */
export type StatsData = StatsResult

export async function loadStats(v: StatsView): Promise<StatsData> {
  const { from, to } = rangeOf(v.period)
  const tzOffsetMin = -new Date().getTimezoneOffset()
  const filters: StatsFilters = { ...v.filters }
  if (!filters.sources?.length) delete filters.sources
  const req = { from, to, bucket: v.bucket, tzOffsetMin, filters, top: 20 }
  const merged = await historyCall<StatsResult>('stats.query', req)
  // «за всё время» — от первой корзины с данными
  if (v.period === 'all') {
    const used = new Set([...merged.byTimeModel, ...merged.byTimeSource].map((p) => p.bucket).concat(merged.activity.map((a) => a.bucket)))
    const first = merged.buckets.findIndex((b) => used.has(b))
    if (first > 0) merged.buckets = merged.buckets.slice(first)
  }
  return merged
}

// --- подписи ---

export function sourceLabel(s: string): string {
  switch (s) {
    case 'sdk':
      return t('Claude Code — Code Lab и SDK')
    case 'cli':
      return t('Claude Code — терминал')
    case 'vscode':
      return 'Claude Code — VS Code'
    case 'claude':
      return 'Claude Code'
    case 'anthropic-api':
      return 'Claude API'
    case 'openai-api':
      return 'OpenAI API'
    case 'codex-chatgpt':
      return 'Codex'
    case 'grok-subscription':
      return 'Grok'
    case 'local-openai':
      return t('Локальные модели')
    default:
      return s || t('другое')
  }
}

export function accountLabel(id: string): string {
  if (!id) return t('без аккаунта')
  if (id === 'claude-main') return t('Основной вход Claude')
  const a = useAccounts.getState().list.find((x) => x.id === id)
  return a ? t(a.label) : id
}

export const projectLabel = (p: string) => (p ? projectName(p) : t('без папки'))
/** claude-opus-5-5 → Claude Opus 5.5, claude-sonnet-4-20250514 → Claude Sonnet 4; прочие — как есть. */
export function modelLabel(m: string): string {
  if (!m) return t('неизвестная')
  const c = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(m)
  if (!c) return m
  return `Claude ${c[1]![0]!.toUpperCase()}${c[1]!.slice(1)} ${c[2]}${c[3] ? `.${c[3]}` : ''}`
}

export function filterLabel(kind: FilterKind, value: string): string {
  return kind === 'sources' ? sourceLabel(value) : kind === 'accounts' ? accountLabel(value) : kind === 'projects' ? projectLabel(value) : modelLabel(value)
}

/** Щелчок по строке лимитов с вкладки провайдера — отбор по нему; с вкладки подписки Claude — без отбора (всё). */
export function sourceOfProvider(p: ProviderKind | undefined): string[] | undefined {
  if (!p || p === 'claude-subscription') return undefined
  return [p]
}

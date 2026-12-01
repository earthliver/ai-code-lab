// Вкладка «Статистика»: стоимость (оценка по тарифам API), токены, запросы и сессии во времени и в разрезах — модели,
// источники, проекты, аккаунты, инструменты, часы активности, самые дорогие сессии.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { locale, t, tp } from '@efpat/shared/i18n'
import { tokensTotal, type StatsPoint, type StatsRow } from '@efpat/shared/stats'
import type { SessionDetails } from '@efpat/shared/history'
import type { EditorProps } from '../../editors/registry'
import { historyCall } from '../../history/client'
import { openSession } from '../../history/actions'
import { fmtTokens } from '../../history/format'
import { useQuickInput, type QuickItem } from '../../workbench/quickStore'
import { notify } from '../../state/notify'
import { ChartCard, Heatmap, HBars, Sparkline, StackedColumns, type BarRow, type Series } from './charts'
import { familyColor, familyLabel, familyOf, OTHER, sourceColor, TOKEN_COLOR, TOKEN_KINDS, type TokenKind } from './palette'
import {
  accountLabel,
  filterLabel,
  loadStats,
  modelLabel,
  projectLabel,
  sourceLabel,
  useStatsView,
  type FilterKind,
  type Metric,
  type Period,
  type StatsData,
} from './data'

/** Параметров у вкладки нет: отборы — в useStatsView (общие до перезапуска). */
export type StatsParams = Record<string, never>

// --- формат ---

export function usd(n: number): string {
  if (!n) return '$0'
  if (Math.abs(n) >= 1000) return `$${Math.round(n).toLocaleString(locale())}`
  return `$${n.toLocaleString(locale(), { minimumFractionDigits: n < 10 ? 2 : 0, maximumFractionDigits: n < 10 ? 2 : 0 })}`
}
const usdAxis = (n: number) => (n >= 1000 ? `$${(n / 1000).toLocaleString(locale(), { maximumFractionDigits: 1 })}K` : `$${Math.round(n * 100) / 100}`)
const count = (n: number) => Math.round(n).toLocaleString(locale())
const tokAxis = (n: number) => (n >= 1e9 ? `${Math.round(n / 1e8) / 10}B` : n >= 1e6 ? `${Math.round(n / 1e5) / 10}M` : n >= 1e3 ? `${Math.round(n / 100) / 10}K` : String(n))

function bucketLabel(b: string, bucket: string): string {
  if (bucket === 'month') return new Date(`${b}-15T12:00:00`).toLocaleDateString(locale(), { month: 'short', year: '2-digit' })
  const d = new Date(`${b}T12:00:00`)
  const s = d.toLocaleDateString(locale(), { day: 'numeric', month: 'short' })
  return bucket === 'week' ? t('с {date}', { date: s }) : s
}

const PERIODS: [Period, () => string][] = [
  ['7d', () => t('7 дней')],
  ['30d', () => t('30 дней')],
  ['90d', () => t('90 дней')],
  ['year', () => t('Год')],
  ['all', () => t('Всё время')],
]
const METRICS: [Metric, () => string][] = [
  ['cost', () => t('Стоимость')],
  ['tokens', () => t('Токены')],
  ['prompts', () => t('Запросы')],
  ['sessions', () => t('Сессии')],
]
const KIND_TITLE: Record<FilterKind, () => string> = {
  sources: () => t('Источник'),
  projects: () => t('Проект'),
  models: () => t('Модель'),
  accounts: () => t('Аккаунт'),
}
const TOKEN_TITLE: Record<TokenKind, () => string> = {
  input: () => t('вход'),
  output: () => t('выход'),
  cacheRead: () => t('чтение кеша'),
  cacheWrite: () => t('запись в кеш'),
}

/** Значение строки разбивки по выбранной метрике (запросов по строкам нет — сессии). */
const rowValue = (r: StatsRow, m: Metric) => (m === 'cost' ? r.costUsd : m === 'tokens' ? tokensTotal(r.tokens) : r.sessions)
const metricFormat = (m: Metric) => (m === 'cost' ? usd : m === 'tokens' ? fmtTokens : count)

export function StatsEditor(_props: EditorProps<StatsParams>) {
  const view = useStatsView()
  const [data, setData] = useState<StatsData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [nonce, setNonce] = useState(0)

  const { period, bucket, metric, split, filters } = view
  useEffect(() => {
    let alive = true
    setBusy(true)
    loadStats({ period, bucket, metric, split, filters })
      .then((d) => alive && (setData(d), setError(null)))
      .catch((e: Error) => alive && setError(e.message))
      .finally(() => alive && setBusy(false))
    return () => {
      alive = false
    }
  }, [period, bucket, JSON.stringify(filters), nonce])

  const addFilter = useCallback(
    (kind: FilterKind, value: string) => {
      const cur = filters[kind] ?? []
      if (!cur.includes(value)) view.set({ filters: { ...filters, [kind]: [...cur, value] } })
    },
    [filters],
  )
  const removeFilter = (kind: FilterKind, value: string) => {
    const next = (filters[kind] ?? []).filter((v) => v !== value)
    view.set({ filters: { ...filters, [kind]: next.length ? next : undefined } })
  }
  const pickFilter = () => {
    if (!data) return
    const items: QuickItem[] = []
    for (const kind of ['sources', 'projects', 'models', 'accounts'] as FilterKind[])
      for (const v of data.facets[kind]) if (!(filters[kind] ?? []).includes(v)) items.push({ id: `${kind}:${v}`, label: filterLabel(kind, v), group: KIND_TITLE[kind](), run: () => addFilter(kind, v) })
    useQuickInput.getState().showPick({ placeholder: t('Отбор: источник, проект, модель или аккаунт'), items })
  }

  const fmt = metricFormat(metric)
  const buckets = data?.buckets ?? []

  // главный график: метрика во времени, разбивка по семейству модели или источнику
  const main = useMemo(() => {
    if (!data) return null
    if (metric === 'prompts' || metric === 'sessions') {
      const m = new Map(data.activity.map((a) => [a.bucket, metric === 'prompts' ? a.prompts : a.sessions]))
      return { series: [{ key: 'v', label: metric === 'prompts' ? t('Запросы') : t('Сессии'), color: 'var(--c-series-1)' }] as Series[], value: (b: string) => m.get(b) ?? 0 }
    }
    const pts: StatsPoint[] = split === 'model' ? data.byTimeModel : data.byTimeSource
    const keyOf = (p: StatsPoint) => (split === 'model' ? familyOf(p.key) || '—' : p.key)
    const cell = new Map<string, number>()
    const sums = new Map<string, number>()
    for (const p of pts) {
      const k = keyOf(p)
      const v = metric === 'cost' ? p.costUsd : tokensTotal(p.tokens)
      cell.set(`${p.bucket}|${k}`, (cell.get(`${p.bucket}|${k}`) ?? 0) + v)
      sums.set(k, (sums.get(k) ?? 0) + v)
    }
    // серии — по убыванию вклада; больше восьми — хвост «прочие» (новые цвета не придумываем)
    const order = [...sums.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).map(([k]) => k)
    const head = order.slice(0, 7)
    const tail = new Set(order.slice(7))
    const series: Series[] = head.map((k) => ({ key: k, label: split === 'model' ? (k === '—' ? t('неизвестная') : k === 'Local' ? t('Локальные') : familyLabel(k)) : sourceLabel(k), color: split === 'model' ? familyColor(k) : sourceColor(k) }))
    if (tail.size) series.push({ key: '__other', label: t('прочие'), color: OTHER })
    // стопка снизу вверх — от большего к меньшему
    return {
      series,
      value: (b: string, s: string) => (s === '__other' ? [...tail].reduce((n, k) => n + (cell.get(`${b}|${k}`) ?? 0), 0) : (cell.get(`${b}|${s}`) ?? 0)),
    }
  }, [data, metric, split])

  // токены по видам во времени
  const kinds = useMemo(() => {
    if (!data) return null
    const m = new Map<string, Record<TokenKind, number>>()
    for (const p of data.byTimeModel) {
      const cur = m.get(p.bucket) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
      for (const k of TOKEN_KINDS) cur[k] += p.tokens[k]
      m.set(p.bucket, cur)
    }
    return m
  }, [data])

  const spark = useMemo(() => {
    if (!data) return { cost: [], tokens: [], prompts: [] }
    const cost = new Map<string, number>()
    const tokens = new Map<string, number>()
    for (const p of data.byTimeModel) {
      cost.set(p.bucket, (cost.get(p.bucket) ?? 0) + p.costUsd)
      tokens.set(p.bucket, (tokens.get(p.bucket) ?? 0) + tokensTotal(p.tokens))
    }
    const prompts = new Map(data.activity.map((a) => [a.bucket, a.prompts]))
    return { cost: buckets.map((b) => cost.get(b) ?? 0), tokens: buckets.map((b) => tokens.get(b) ?? 0), prompts: buckets.map((b) => prompts.get(b) ?? 0) }
  }, [data])

  const bars = (rows: StatsRow[], label: (k: string) => string, color: (k: string) => string, limit = 10): BarRow[] => {
    // строки без оценки стоимости (Codex, Grok) не пропадают из «Стоимости» — с пометкой, в конце
    const sorted = rows
      .map((r) => ({ r, v: rowValue(r, metric) }))
      .filter((x) => x.v > 0 || tokensTotal(x.r.tokens) > 0)
      .sort((a, b) => b.v - a.v || tokensTotal(b.r.tokens) - tokensTotal(a.r.tokens))
    const out: BarRow[] = sorted.slice(0, limit).map(({ r, v }) => ({
      key: r.key,
      label: label(r.key),
      value: v,
      text: metric === 'cost' && !v ? t('без оценки') : undefined,
      color: color(r.key),
      note: [`${fmtTokens(tokensTotal(r.tokens))} ${t('токенов')}`, r.costUsd ? `≈ ${usd(r.costUsd)}` : t('без оценки стоимости'), tp(r.sessions, '{n} сессия|{n} сессии|{n} сессий')].join(' · '),
    }))
    const rest = sorted.slice(limit)
    if (rest.length) out.push({ key: '__rest', label: t('прочие ({n})', { n: rest.length }), value: rest.reduce((n, x) => n + x.v, 0), color: OTHER })
    return out
  }
  const pick = (kind: FilterKind) => (key: string) => key !== '__rest' && addFilter(kind, key)

  const open = async (key: string) => {
    try {
      const d = await historyCall<SessionDetails>('session.get', { key })
      if (d.meta) await openSession(d.meta, false)
    } catch (e) {
      notify('error', (e as Error).message)
    }
  }

  const tot = data?.totals
  const rangeText = buckets.length ? `${bucketLabel(buckets[0]!, bucket)} — ${bucketLabel(buckets[buckets.length - 1]!, bucket)}` : ''
  const dayLabels = [t('Пн'), t('Вт'), t('Ср'), t('Чт'), t('Пт'), t('Сб'), t('Вс')]

  return (
    <div className="stats-editor scroll-y">
      <div className="stats-inner">
        <header className="stats-head">
          <div>
            <h1>{t('Статистика')}</h1>
            <div className="muted small">{t('Стоимость — оценка по тарифам API: у подписок это не счёт. Codex, Grok и локальные модели — только токены.')}</div>
          </div>
          <button className="btn small" disabled={busy} onClick={() => setNonce((n) => n + 1)}>
            <i className={`codicon codicon-${busy ? 'loading codicon-modifier-spin' : 'refresh'}`} /> {t('Обновить')}
          </button>
        </header>

        <div className="stats-bar" role="toolbar">
          <div className="st-seg" role="radiogroup" aria-label={t('Период')}>
            {PERIODS.map(([p, label]) => (
              <button key={p} role="radio" aria-checked={period === p} className={period === p ? 'on' : ''} onClick={() => view.set({ period: p })}>
                {label()}
              </button>
            ))}
          </div>
          <select className="select" aria-label={t('Шаг')} value={bucket} onChange={(e) => view.set({ bucket: e.target.value as typeof bucket })}>
            <option value="day">{t('по дням')}</option>
            <option value="week">{t('по неделям')}</option>
            <option value="month">{t('по месяцам')}</option>
          </select>
          <div className="st-seg" role="radiogroup" aria-label={t('Что считать')}>
            {METRICS.map(([m, label]) => (
              <button key={m} role="radio" aria-checked={metric === m} className={metric === m ? 'on' : ''} onClick={() => view.set({ metric: m })}>
                {label()}
              </button>
            ))}
          </div>
          <span className="st-filters">
            {(Object.keys(KIND_TITLE) as FilterKind[]).flatMap((kind) =>
              (filters[kind] ?? []).map((v) => (
                <span key={`${kind}:${v}`} className="chip st-filter">
                  <span className="muted">{KIND_TITLE[kind]()}:</span> {filterLabel(kind, v)}
                  <button className="icon-btn" aria-label={t('Убрать отбор')} onClick={() => removeFilter(kind, v)}>
                    <i className="codicon codicon-close" />
                  </button>
                </span>
              )),
            )}
            <button className="btn small" onClick={pickFilter} disabled={!data}>
              <i className="codicon codicon-filter" /> {t('Отбор…')}
            </button>
          </span>
        </div>

        {error && <div className="chat-notice error">{error}</div>}
        {data?.indexing && <div className="muted small stats-note">{t('Идёт индексация истории — данные неполные.')}</div>}

        {tot && (
          <div className="st-kpis">
            <div className="st-kpi st-kpi-hero">
              <div className="st-kpi-label">{t('Стоимость ≈')}</div>
              <div className="st-kpi-value">{usd(tot.costUsd)}</div>
              <Sparkline values={spark.cost} />
              <div className="muted small">{rangeText}</div>
            </div>
            <div className="st-kpi">
              <div className="st-kpi-label">{t('Токены')}</div>
              <div className="st-kpi-value">{fmtTokens(tokensTotal(tot.tokens))}</div>
              <Sparkline values={spark.tokens} />
              <div className="muted small">
                {t('вход {i} · выход {o} · кеш {c}', { i: fmtTokens(tot.tokens.input), o: fmtTokens(tot.tokens.output), c: fmtTokens(tot.tokens.cacheRead + tot.tokens.cacheWrite) })}
              </div>
            </div>
            <div className="st-kpi">
              <div className="st-kpi-label">{t('Запросы')}</div>
              <div className="st-kpi-value">{count(tot.prompts)}</div>
              <Sparkline values={spark.prompts} />
              <div className="muted small">{t('{s} · активных дней {d}', { s: tp(tot.sessions, '{n} сессия|{n} сессии|{n} сессий'), d: tot.activeDays })}</div>
            </div>
            <div className="st-kpi">
              <div className="st-kpi-label">{t('Инструменты')}</div>
              <div className="st-kpi-value">{count(tot.toolCalls)}</div>
              <div className="muted small">
                {t('ошибок {n} ({pct}%)', { n: count(tot.toolErrors), pct: tot.toolCalls ? Math.round((tot.toolErrors / tot.toolCalls) * 1000) / 10 : 0 })}
              </div>
              <div className="muted small">
                {t('субагенты — {pct}% токенов', { pct: tokensTotal(tot.tokens) ? Math.round((tot.subagentTokens / tokensTotal(tot.tokens)) * 100) : 0 })}
              </div>
            </div>
            {tot.unpricedTokens > 0 && (
              <div className="st-kpi">
                <div className="st-kpi-label">{t('Без оценки')}</div>
                <div className="st-kpi-value">{fmtTokens(tot.unpricedTokens)}</div>
                <div className="muted small">{t('токенов Codex, Grok и моделей вне прейскуранта')}</div>
              </div>
            )}
          </div>
        )}

        {data && main && (
          <ChartCard
            title={METRICS.find(([m]) => m === metric)![1]()}
            subtitle={metric === 'cost' || metric === 'tokens' ? (split === 'model' ? t('по семействам моделей') : t('по источникам')) : undefined}
            legend={main.series}
            actions={
              metric === 'cost' || metric === 'tokens' ? (
                <select className="select small" aria-label={t('Разбить по')} value={split} onChange={(e) => view.set({ split: e.target.value as typeof split })}>
                  <option value="model">{t('по моделям')}</option>
                  <option value="source">{t('по источникам')}</option>
                </select>
              ) : undefined
            }
            table={() => (
              <table className="st-table">
                <thead>
                  <tr>
                    <th>{t('Период')}</th>
                    {main.series.map((s) => (
                      <th key={s.key}>{s.label}</th>
                    ))}
                    <th>{t('Всего')}</th>
                  </tr>
                </thead>
                <tbody>
                  {buckets.map((b) => (
                    <tr key={b}>
                      <td>{bucketLabel(b, bucket)}</td>
                      {main.series.map((s) => (
                        <td key={s.key}>{fmt(main.value(b, s.key))}</td>
                      ))}
                      <td>{fmt(main.series.reduce((n, s) => n + main.value(b, s.key), 0))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          >
            <StackedColumns
              buckets={buckets}
              series={main.series}
              value={main.value}
              format={fmt}
              axisFormat={metric === 'cost' ? usdAxis : metric === 'tokens' ? tokAxis : count}
              bucketLabel={(b) => bucketLabel(b, bucket)}
            />
          </ChartCard>
        )}

        {data && kinds && (
          <ChartCard
            title={t('Токены по видам')}
            subtitle={t('вход, выход, чтение и запись кеша')}
            legend={TOKEN_KINDS.map((k) => ({ key: k, label: TOKEN_TITLE[k](), color: TOKEN_COLOR[k] }))}
            table={() => (
              <table className="st-table">
                <thead>
                  <tr>
                    <th>{t('Период')}</th>
                    {TOKEN_KINDS.map((k) => (
                      <th key={k}>{TOKEN_TITLE[k]()}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {buckets.map((b) => (
                    <tr key={b}>
                      <td>{bucketLabel(b, bucket)}</td>
                      {TOKEN_KINDS.map((k) => (
                        <td key={k}>{fmtTokens(kinds.get(b)?.[k] ?? 0)}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          >
            <StackedColumns
              buckets={buckets}
              series={TOKEN_KINDS.map((k) => ({ key: k, label: TOKEN_TITLE[k](), color: TOKEN_COLOR[k] }))}
              value={(b, k) => kinds.get(b)?.[k as TokenKind] ?? 0}
              format={fmtTokens}
              axisFormat={tokAxis}
              bucketLabel={(b) => bucketLabel(b, bucket)}
              height={180}
            />
          </ChartCard>
        )}

        {data && (
          <div className="st-grid">
            {(
              [
                ['models', t('Модели'), data.byModel, modelLabel, (k: string) => familyColor(familyOf(k))],
                ['sources', t('Источники'), data.bySource, sourceLabel, sourceColor],
                ['projects', t('Проекты'), data.byProject, projectLabel, () => 'var(--c-series-1)'],
                ['accounts', t('Аккаунты'), data.byAccount, accountLabel, () => 'var(--c-series-1)'],
              ] as [FilterKind, string, StatsRow[], (k: string) => string, (k: string) => string][]
            ).map(([kind, title, rows, label, color]) => (
              <ChartCard
                key={kind}
                title={title}
                subtitle={metric === 'prompts' || metric === 'sessions' ? t('сессии') : METRICS.find(([m]) => m === metric)![1]().toLowerCase()}
                table={() => (
                  <table className="st-table">
                    <thead>
                      <tr>
                        <th>{title}</th>
                        <th>{t('Стоимость ≈')}</th>
                        <th>{t('Токены')}</th>
                        <th>{t('Сессии')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r) => (
                        <tr key={r.key}>
                          <td>{label(r.key)}</td>
                          <td>{r.costUsd ? usd(r.costUsd) : '—'}</td>
                          <td>{fmtTokens(tokensTotal(r.tokens))}</td>
                          <td>{count(r.sessions)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              >
                <HBars rows={bars(rows, label, color)} format={fmt} onPick={pick(kind)} pickTitle={t('Щелчок — отбор')} />
              </ChartCard>
            ))}
          </div>
        )}

        {data && (
          <div className="st-grid">
            <ChartCard
              title={t('Инструменты')}
              subtitle={t('вызовы; в подсказке — доля ошибок')}
              table={() => (
                <table className="st-table">
                  <thead>
                    <tr>
                      <th>{t('Инструмент')}</th>
                      <th>{t('Вызовы')}</th>
                      <th>{t('Ошибки')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.tools.map((x) => (
                      <tr key={x.tool}>
                        <td>{x.tool}</td>
                        <td>{count(x.calls)}</td>
                        <td>{count(x.errors)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            >
              <HBars
                rows={data.tools.slice(0, 12).map((x) => ({
                  key: x.tool,
                  label: x.tool,
                  value: x.calls,
                  color: 'var(--c-series-1)',
                  note: t('ошибок {n} ({pct}%)', { n: count(x.errors), pct: x.calls ? Math.round((x.errors / x.calls) * 1000) / 10 : 0 }),
                }))}
                format={count}
              />
            </ChartCard>
            <ChartCard
              title={t('Когда вы работаете')}
              subtitle={t('запросы по дням недели и часам')}
              table={() => (
                <table className="st-table">
                  <thead>
                    <tr>
                      <th />
                      {Array.from({ length: 24 }, (_, h) => (
                        <th key={h}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {data.heat.map((row, d) => (
                      <tr key={d}>
                        <td>{dayLabels[d]}</td>
                        {row.map((v, h) => (
                          <td key={h}>{v || ''}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            >
              <Heatmap cells={data.heat} dayLabels={dayLabels} format={(n) => tp(n, '{n} запрос|{n} запроса|{n} запросов')} />
            </ChartCard>
          </div>
        )}

        {data && (
          <section className="st-card">
            <header className="st-card-head">
              <div>
                <h3>{t('Самые дорогие сессии')}</h3>
                <div className="muted small">{t('за период; щелчок — открыть сессию')}</div>
              </div>
            </header>
            {data.top.length ? (
              <table className="st-table st-top">
                <colgroup>
                  <col className="c-title" />
                  <col className="c-src" />
                  <col className="c-models" />
                  <col className="c-prompts" />
                  <col className="c-tokens" />
                  <col className="c-cost" />
                  <col className="c-when" />
                </colgroup>
                <thead>
                  <tr>
                    <th>{t('Сессия')}</th>
                    <th>{t('Источник')}</th>
                    <th>{t('Модели')}</th>
                    <th>{t('Запросы')}</th>
                    <th>{t('Токены')}</th>
                    <th>{t('Стоимость ≈')}</th>
                    <th>{t('Последняя активность')}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.top.map((s) => (
                    <tr key={s.key} className="pickable" onClick={() => void open(s.key)} title={s.project ?? ''}>
                      <td className="ellipsis">{s.title || t('Без названия')}</td>
                      <td>{sourceLabel(s.source)}</td>
                      <td className="ellipsis">{s.models.map(modelLabel).join(', ')}</td>
                      <td>{count(s.prompts)}</td>
                      <td>{fmtTokens(tokensTotal(s.tokens))}</td>
                      <td>{s.costUsd ? usd(s.costUsd) : '—'}</td>
                      <td>{s.updatedAt ? new Date(s.updatedAt).toLocaleString(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div className="muted small st-empty">{t('За период сессий нет')}</div>
            )}
          </section>
        )}
        {!data && !error && <div className="muted pad">{t('Загрузка…')}</div>}
      </div>
    </div>
  )
}

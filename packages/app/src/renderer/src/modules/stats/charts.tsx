// Графики статистики — свой SVG без библиотек. Правила (dataviz): столбец не толще 24 px, скругление 4 px только у
// конца данных, зазор 2 px цвета поверхности между сегментами стопки, сетка — волосяные линии, легенда при двух и
// более сериях, текст — цветом текста, а не серии; у каждого графика — подсказка при наведении и вид «Таблицей».
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { t } from '@efpat/shared/i18n'
import { heatStep } from './palette'

export interface Series {
  key: string
  label: string
  color: string
}

/** Ширина контейнера (перерисовка при изменении). */
function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null)
  const [w, setW] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setW(el.clientWidth))
    ro.observe(el)
    setW(el.clientWidth)
    return () => ro.disconnect()
  }, [])
  return [ref, w]
}

/** «Круглые» деления оси: 0 … max не меньше данных. */
export function niceTicks(max: number, count = 4): number[] {
  if (!(max > 0)) return [0, 1]
  const raw = max / count
  const pow = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? raw
  const out: number[] = []
  for (let v = 0; v <= max + step * 0.0001; v += step) out.push(v)
  if (out[out.length - 1]! < max) out.push(out[out.length - 1]! + step)
  return out
}

/** Прямоугольник со скруглёнными верхними углами (конец данных), низ квадратный (база). */
function topRounded(x: number, y: number, w: number, h: number, r: number): string {
  const rr = Math.max(0, Math.min(r, w / 2, h))
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`
}

/** Карточка графика: заголовок, легенда, график или таблица. */
export function ChartCard(props: { title: string; subtitle?: string; legend?: Series[]; table: () => ReactNode; children: ReactNode; className?: string; actions?: ReactNode }) {
  const [asTable, setAsTable] = useState(false)
  return (
    <section className={`st-card${props.className ? ' ' + props.className : ''}`}>
      <header className="st-card-head">
        <div>
          <h3>{props.title}</h3>
          {props.subtitle && <div className="muted small">{props.subtitle}</div>}
        </div>
        <div className="st-card-actions">
          {props.actions}
          <button className="icon-btn" title={asTable ? t('Графиком') : t('Таблицей')} aria-pressed={asTable} onClick={() => setAsTable(!asTable)}>
            <i className={`codicon codicon-${asTable ? 'graph' : 'table'}`} />
          </button>
        </div>
      </header>
      {props.legend && props.legend.length > 1 && !asTable && (
        <ul className="st-legend">
          {props.legend.map((s) => (
            <li key={s.key}>
              <span className="st-swatch" style={{ background: s.color }} />
              {s.label}
            </li>
          ))}
        </ul>
      )}
      {asTable ? <div className="st-table-wrap">{props.table()}</div> : props.children}
    </section>
  )
}

interface Tip {
  x: number
  y: number
  content: ReactNode
}

function TipBox({ tip, width }: { tip: Tip | null; width: number }) {
  if (!tip) return null
  const left = Math.min(Math.max(8, tip.x + 12), Math.max(8, width - 220))
  return (
    <div className="st-tip" style={{ left, top: Math.max(0, tip.y - 8) }} role="tooltip">
      {tip.content}
    </div>
  )
}

/** Столбцы по времени со стопкой серий. */
export function StackedColumns(props: {
  buckets: string[]
  series: Series[]
  value: (bucket: string, series: string) => number
  format: (n: number) => string
  axisFormat?: (n: number) => string
  bucketLabel: (b: string) => string
  height?: number
}) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const [tip, setTip] = useState<Tip | null>(null)
  const [hover, setHover] = useState<number | null>(null)
  const height = props.height ?? 220
  const pad = { top: 12, right: 8, bottom: 22, left: 56 }
  const plotW = Math.max(10, width - pad.left - pad.right)
  const plotH = height - pad.top - pad.bottom
  const totals = props.buckets.map((b) => props.series.reduce((n, s) => n + Math.max(0, props.value(b, s.key)), 0))
  const ticks = niceTicks(Math.max(...totals, 0))
  const top = ticks[ticks.length - 1]!
  const band = props.buckets.length ? plotW / props.buckets.length : plotW
  const barW = Math.max(2, Math.min(24, band * 0.7))
  const y = (v: number) => pad.top + plotH - (v / top) * plotH
  const every = Math.max(1, Math.ceil(props.buckets.length / Math.max(1, Math.floor(plotW / 64))))
  const axis = props.axisFormat ?? props.format

  const show = (i: number, e: React.MouseEvent) => {
    const b = props.buckets[i]!
    const rows = props.series.map((s) => ({ s, v: props.value(b, s.key) })).filter((r) => r.v > 0)
    setHover(i)
    setTip({
      x: e.nativeEvent.offsetX,
      y: e.nativeEvent.offsetY,
      content: (
        <>
          <div className="st-tip-title">{props.bucketLabel(b)}</div>
          {rows.reverse().map((r) => (
            <div key={r.s.key} className="st-tip-row">
              <span className="st-swatch" style={{ background: r.s.color }} />
              <span>{r.s.label}</span>
              <b>{props.format(r.v)}</b>
            </div>
          ))}
          {rows.length > 1 && (
            <div className="st-tip-row st-tip-total">
              <span />
              <span>{t('Всего')}</span>
              <b>{props.format(totals[i]!)}</b>
            </div>
          )}
          {!rows.length && <div className="muted">{t('нет данных')}</div>}
        </>
      ),
    })
  }

  return (
    <div ref={ref} className="st-chart" onMouseLeave={() => (setTip(null), setHover(null))}>
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label={t('Столбцы по периодам; подробности — в подсказке и таблице')}>
          {ticks.map((v) => (
            <g key={v}>
              <line className="st-grid" x1={pad.left} x2={width - pad.right} y1={y(v)} y2={y(v)} />
              <text className="st-axis" x={pad.left - 6} y={y(v)} dy="0.32em" textAnchor="end">
                {axis(v)}
              </text>
            </g>
          ))}
          {props.buckets.map((b, i) => {
            const x = pad.left + i * band + (band - barW) / 2
            let acc = 0
            const segs = props.series
              .map((s) => ({ s, v: Math.max(0, props.value(b, s.key)) }))
              .filter((r) => r.v > 0)
            return (
              <g key={b} opacity={hover !== null && hover !== i ? 0.55 : 1}>
                {segs.map((r, k) => {
                  const y0 = y(acc)
                  acc += r.v
                  const y1 = y(acc)
                  // зазор 2 px между сегментами — сверху каждого, кроме верхнего
                  const last = k === segs.length - 1
                  const h = Math.max(0, y0 - y1 - (last ? 0 : 2))
                  if (h <= 0) return null
                  return last ? (
                    <path key={r.s.key} d={topRounded(x, y1, barW, h, 4)} style={{ fill: r.s.color }} />
                  ) : (
                    <rect key={r.s.key} x={x} y={y1 + 2} width={barW} height={h} style={{ fill: r.s.color }} />
                  )
                })}
                <rect className="st-hit" x={pad.left + i * band} y={pad.top} width={band} height={plotH} onMouseMove={(e) => show(i, e)} />
              </g>
            )
          })}
          <line className="st-base" x1={pad.left} x2={width - pad.right} y1={y(0)} y2={y(0)} />
          {props.buckets.map((b, i) =>
            i % every === 0 ? (
              <text key={b} className="st-axis" x={pad.left + i * band + band / 2} y={height - 6} textAnchor="middle">
                {props.bucketLabel(b)}
              </text>
            ) : null,
          )}
        </svg>
      )}
      <TipBox tip={tip} width={width} />
    </div>
  )
}

export interface BarRow {
  key: string
  label: string
  value: number
  color: string
  /** вторая строка подсказки */
  note?: string
  /** подпись вместо числа (например, «без оценки») */
  text?: string
}

/** Горизонтальные полосы разбивки: подпись, полоса, значение на конце. Щелчок — отбор по строке. */
export function HBars(props: { rows: BarRow[]; format: (n: number) => string; onPick?: (key: string) => void; pickTitle?: string; empty?: string }) {
  const max = Math.max(...props.rows.map((r) => r.value), 0)
  if (!props.rows.length) return <div className="muted small st-empty">{props.empty ?? t('нет данных')}</div>
  return (
    <ul className="st-hbars">
      {props.rows.map((r) => (
        <li
          key={r.key}
          className={props.onPick ? 'pickable' : ''}
          title={[r.label, r.text ?? props.format(r.value), r.note, props.onPick ? props.pickTitle : ''].filter(Boolean).join('\n')}
          onClick={props.onPick ? () => props.onPick!(r.key) : undefined}
        >
          <span className="st-hbar-label ellipsis">{r.label}</span>
          <span className="st-hbar-track">
            <span className="st-hbar" style={{ width: `${max > 0 ? Math.max(1, (r.value / max) * 100) : 1}%`, background: r.color }} />
          </span>
          <span className={`st-hbar-value${r.text ? ' muted' : ''}`}>{r.text ?? props.format(r.value)}</span>
        </li>
      ))}
    </ul>
  )
}

/** Карта активности: дни недели × часы. */
export function Heatmap(props: { cells: number[][]; dayLabels: string[]; format: (n: number) => string }) {
  const [tip, setTip] = useState<Tip | null>(null)
  const [ref, width] = useWidth<HTMLDivElement>()
  const max = Math.max(...props.cells.flat(), 0)
  // ступени: доли от максимума (0 — пусто)
  const step = (v: number) => (v <= 0 ? 0 : Math.min(5, 1 + Math.floor((v / max) * 4.999)))
  return (
    <div ref={ref} className="st-chart st-heat" onMouseLeave={() => setTip(null)}>
      <div className="st-heat-grid" role="img" aria-label={t('Запросы по дням недели и часам')}>
        <span />
        {Array.from({ length: 24 }, (_, h) => (
          <span key={h} className="st-axis st-heat-hour">
            {h % 3 === 0 ? h : ''}
          </span>
        ))}
        {props.cells.map((row, d) => (
          <div key={d} className="st-heat-row">
            <span className="st-axis st-heat-day">{props.dayLabels[d]}</span>
            {row.map((v, h) => (
              <span
                key={h}
                className="st-heat-cell"
                style={{ background: step(v) ? heatStep(step(v)) : undefined }}
                onMouseMove={(e) => {
                  const box = (e.currentTarget.parentElement?.parentElement as HTMLElement).getBoundingClientRect()
                  setTip({
                    x: e.clientX - box.left,
                    y: e.clientY - box.top,
                    content: (
                      <>
                        <div className="st-tip-title">
                          {props.dayLabels[d]}, {String(h).padStart(2, '0')}:00–{String(h).padStart(2, '0')}:59
                        </div>
                        <div>{props.format(v)}</div>
                      </>
                    ),
                  })
                }}
              />
            ))}
          </div>
        ))}
      </div>
      <TipBox tip={tip} width={width} />
    </div>
  )
}

/** Мини-ряд в плитке: значения по корзинам, последняя точка — акцентом. */
export function Sparkline({ values }: { values: number[] }) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const h = 28
  const max = Math.max(...values, 0)
  if (values.length < 2 || max <= 0) return <div ref={ref} className="st-spark" />
  const x = (i: number) => 2 + (i / (values.length - 1)) * Math.max(1, width - 6)
  const y = (v: number) => h - 3 - (v / max) * (h - 6)
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('')
  const last = values.length - 1
  return (
    <div ref={ref} className="st-spark" aria-hidden="true">
      {width > 0 && (
        <svg width={width} height={h}>
          <path d={d} className="st-spark-line" />
          <circle cx={x(last)} cy={y(values[last]!)} r={3} className="st-spark-dot" />
        </svg>
      )}
    </div>
  )
}

/** Перерисовать, когда вкладка снова видна (скрытая вкладка не меряет ширину). */
export function useRemeasure(visible: boolean): void {
  const [, set] = useState(0)
  useEffect(() => {
    if (visible) set((n) => n + 1)
  }, [visible])
}

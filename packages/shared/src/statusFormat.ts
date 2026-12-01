/**
 * Вид строки состояния: шаблон с подстановками и готовые пресеты, модели и окна контекста.
 *
 * Тот же шаблон, что у расширения Claude Status для VS Code: имена переменных совпадают, поэтому свой
 * шаблон из настроек расширения подходит и сюда.
 */
import type { LimitsSnapshot } from './agent/events'
import { locale, t } from './i18n'

export function prettyModel(id?: string): string {
  if (!id) return 'Claude'
  const m = id.toLowerCase()
  const fam = m.includes('opus')
    ? 'Opus'
    : m.includes('sonnet')
      ? 'Sonnet'
      : m.includes('haiku')
        ? 'Haiku'
        : m.includes('fable')
          ? 'Fable'
          : m.includes('mythos')
            ? 'Mythos'
            : null
  const ver = m.match(/(\d+)(?:[-.](\d+))?/)
  if (fam && ver) return ver[2] ? `${fam} ${ver[1]}.${ver[2]}` : `${fam} ${ver[1]}`
  return fam ?? id
}

/** Окно контекста по имени модели — для журналов, где SDK его не сообщает. */
export function contextWindowFor(model?: string): { tokens: number; estimated: boolean } {
  const m = (model || '').toLowerCase()
  if (/\[1m\]/.test(m)) return { tokens: 1_000_000, estimated: false }
  if (/fable|mythos/.test(m)) return { tokens: 1_000_000, estimated: false }
  if (/opus-4-(?:[6-9]|\d\d)\b/.test(m) || /sonnet-4-(?:[6-9]|\d\d)\b/.test(m)) return { tokens: 1_000_000, estimated: false }
  if (/(?:opus|sonnet)-(?:[5-9]|\d\d)(?:-|\b)/.test(m)) return { tokens: 1_000_000, estimated: false }
  if (/haiku/.test(m) || /opus|sonnet/.test(m)) return { tokens: 200_000, estimated: false }
  return { tokens: 200_000, estimated: true }
}

export function formatTokens(num: number): string {
  if (num >= 1_000_000) {
    const val = Math.round(num / 100_000) / 10
    return Number.isInteger(val) ? `${val.toFixed(0)}m` : `${val.toFixed(1)}m`
  }
  if (num >= 1000) return `${Math.round(num / 1000)}k`
  return String(num)
}

export function pctUsed(current: number, size: number): number {
  if (size <= 0) return 0
  return Math.min(100, Math.floor((current * 100) / size))
}

/** Наборы символов шкалы: [заполненная ячейка, пустая]. */
export const BAR_STYLES: Record<string, [string, string]> = {
  squares: ['▰', '▱'],
  blocks: ['█', '░'],
  dots: ['●', '○'],
  bars: ['▮', '▯'],
  ascii: ['=', '·'],
}

/** {dot}: кружок по доле заполнения. */
const DOTS = ['○', '◔', '◑', '◕', '●']

export type StatusPreset = 'minimal' | 'compact' | 'bar' | 'full' | 'custom'

/** Порядок пресетов в настройках: от компактного к подробному. */
export const PRESET_ORDER: StatusPreset[] = ['minimal', 'compact', 'bar', 'full', 'custom']

/**
 * Готовые шаблоны строки контекста. Лимиты 5ч/7д у приложения — отдельный элемент строки,
 * поэтому в пресетах их нет; переменные {5hPct} и др. доступны для своего шаблона.
 */
export const STATUS_PRESETS: Record<Exclude<StatusPreset, 'custom'>, string> = {
  minimal: '{dot} {pct}%',
  compact: '{dot} {model} {pct}%',
  bar: '{icon} {model}[·{effort}] {bar} {pct}%',
  // t() без подстановок оставляет {left} в шаблоне как есть
  full: `{icon} {model}[·{effort}] · {used}/{total} · {pct}%[ · ${t('осталось {left}')}]`,
}

export interface StatusLook {
  preset: StatusPreset
  format: string
  barStyle: string
  barWidth: number
  barChars?: string
  warnPercent: number
  errorPercent: number
}

export const DEFAULT_LOOK: StatusLook = {
  preset: 'bar',
  format: '',
  barStyle: 'squares',
  barWidth: 8,
  warnPercent: 70,
  errorPercent: 90,
}

/**
 * Шкала контекста. Ненулевой расход даёт минимум одну заполненную ячейку, а неполное окно —
 * минимум одну пустую: иначе при 8 ячейках всё до 6% выглядит как «пусто», а от 94% — «под завязку».
 */
export function renderBar(pct: number, look: Partial<StatusLook> = {}): string {
  const width = Math.min(40, Math.max(1, Math.round(look.barWidth ?? DEFAULT_LOOK.barWidth) || 8))
  const style = BAR_STYLES[look.barStyle ?? 'squares'] ?? BAR_STYLES.squares!
  const custom = Array.from(look.barChars ?? '')
  const filledChar = custom[0] || style[0]
  const emptyChar = custom[1] || style[1]
  const p = Math.max(0, Math.min(100, Number(pct) || 0))
  let filled = Math.round((p / 100) * width)
  if (p > 0 && filled === 0) filled = 1
  if (p < 100 && filled === width) filled = width - 1
  return filledChar.repeat(filled) + emptyChar.repeat(width - filled)
}

export function dot(pct: number): string {
  const p = Math.max(0, Math.min(100, Number(pct) || 0))
  if (p <= 0) return DOTS[0]!
  if (p >= 100) return DOTS[DOTS.length - 1]!
  return DOTS[Math.min(DOTS.length - 2, Math.max(1, Math.round(p / 25)))]!
}

export function levelOf(pct: number, look: Partial<StatusLook> = {}): 'normal' | 'warning' | 'error' {
  if (pct >= (look.errorPercent ?? DEFAULT_LOOK.errorPercent)) return 'error'
  if (pct >= (look.warnPercent ?? DEFAULT_LOOK.warnPercent)) return 'warning'
  return 'normal'
}

/** Значок меняется по тем же порогам, что и подсветка. Синтаксис $(имя) — значки codicon. */
export function contextIcon(pct: number, look: Partial<StatusLook> = {}): string {
  const l = levelOf(pct, look)
  return l === 'error' ? '$(error)' : l === 'warning' ? '$(warning)' : '$(circle-outline)'
}

const time = (d: Date) => d.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })
const weekday = (d: Date) => d.toLocaleDateString(locale(), { weekday: 'short' })

/**
 * Момент обнуления лимита: для 5ч — время, для 7д — с днём недели. Просроченный момент —
 * это не обновившиеся данные, и он не показывается вовсе (минута форы на расхождение часов).
 */
export function resetAt(ms: number | undefined, withWeekday: boolean, now = Date.now()): string {
  if (!ms || !Number.isFinite(ms)) return ''
  if (ms - now < -60_000) return ''
  const d = new Date(ms)
  return withWeekday ? `${weekday(d)} ${time(d)}` : time(d)
}

/** Сколько осталось до обнуления. */
export function timeLeft(ms: number | undefined, now = Date.now()): string {
  if (!ms || !Number.isFinite(ms)) return ''
  const left = ms - now
  if (left <= 0) return ''
  const min = Math.round(left / 60_000)
  if (min < 60) return t('{m}м', { m: min })
  const h = Math.floor(min / 60)
  if (h < 24) return t('{h}ч {m}м', { h, m: min % 60 })
  return t('{d}д {h}ч', { d: Math.floor(h / 24), h: h % 24 })
}

function money(v: number | undefined): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return ''
  return '$' + (Number.isInteger(v) ? String(v) : v.toFixed(2))
}

/** доля 0..1 → целые проценты */
const pctOf = (u: number | undefined) => (u === undefined ? '' : String(Math.min(100, Math.max(0, Math.floor(u * 100)))))

export function templateOf(look: Partial<StatusLook>): string {
  const preset = look.preset ?? DEFAULT_LOOK.preset
  if (preset !== 'custom') return STATUS_PRESETS[preset]
  return look.format?.trim() || STATUS_PRESETS.bar
}

export interface StatusInput {
  model?: string
  effort?: string
  title?: string
  usedTokens: number
  windowTokens: number
  limits?: LimitsSnapshot | null
}

/** Значения всех переменных шаблона — ими же настройки показывают справку по формату. */
export function buildVars(input: StatusInput, look: Partial<StatusLook> = {}, now = Date.now()): Record<string, string> {
  const pct = pctUsed(input.usedTokens, input.windowTokens)
  const remain = Math.max(0, input.windowTokens - input.usedTokens)
  const title = (input.title ?? '').replace(/\s+/g, ' ').trim()
  const l = input.limits ?? undefined
  const over = l?.overage?.enabled ? l.overage : undefined
  const extraUsed = money(over?.usedCredits)
  const extraLimit = money(over?.monthlyLimit)
  const pm = l?.perModel?.[0]
  return {
    model: prettyModel(input.model),
    pct: String(pct),
    leftPct: String(Math.max(0, 100 - pct)),
    used: formatTokens(input.usedTokens),
    total: formatTokens(input.windowTokens),
    window: formatTokens(input.windowTokens),
    left: formatTokens(remain),
    bar: renderBar(pct, look),
    dot: dot(pct),
    icon: contextIcon(pct, look),
    '5hPct': pctOf(l?.fiveHour?.utilization),
    '7dPct': pctOf(l?.sevenDay?.utilization),
    '5hReset': resetAt(l?.fiveHour?.resetsAt, false, now),
    '7dReset': resetAt(l?.sevenDay?.resetsAt, true, now),
    '5hIn': timeLeft(l?.fiveHour?.resetsAt, now),
    '7dIn': timeLeft(l?.sevenDay?.resetsAt, now),
    '7dModel': pm?.name ?? '',
    '7dModelPct': pctOf(pm?.utilization),
    '7dModelReset': resetAt(pm?.resetsAt, true, now),
    '7dModelIn': timeLeft(pm?.resetsAt, now),
    extraUsed,
    extraLimit,
    extra: extraUsed && extraLimit ? `${extraUsed}/${extraLimit}` : extraUsed,
    extraPct: pctOf(over?.utilization),
    effort: input.effort ?? '',
    title: title.length > 30 ? `${title.slice(0, 29)}…` : title,
  }
}

/**
 * Подстановка переменных. `[...]` — необязательная группа: исчезает целиком, если хоть одна
 * переменная внутри пустая. Ноль пустым не считается: «5ч 0%» показывается.
 */
export function fillTemplate(text: string, vars: Record<string, string>): string {
  const sub = (chunk: string, dropIfEmpty: boolean): string => {
    let empty = false
    const out = chunk.replace(/\{(\w+)\}/g, (m, key: string) => {
      if (!Object.prototype.hasOwnProperty.call(vars, key)) return m
      const v = vars[key] ?? ''
      if (v === '') empty = true
      return v
    })
    return empty && dropIfEmpty ? '' : out
  }
  return sub(text.replace(/\[([^[\]]*)\]/g, (_m, inner: string) => sub(inner, true)), false)
}

export function renderStatusText(input: StatusInput, look: Partial<StatusLook> = {}, template?: string): string {
  return fillTemplate(template ?? templateOf(look), buildVars(input, look))
}

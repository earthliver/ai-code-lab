/**
 * Сжатие контекста в простое — перенос `idleCompaction` из Claude Code CLI (2.1.x, класс таймера и проверка условий
 * рядом с `tengu_idle_compact_fired`; правило: что есть в официальном Claude Code — переносим его логику).
 *
 * После хода ставится таймер на 90% срока жизни кеша промпта от последней активности — при часовом кеше подписки это
 * 54-я минута. Срабатывает, пока кеш ещё тёплый: /compact читает историю из кеша, примерно в десять раз дешевле, чем
 * перечитать её после сброса. Условия те же, что у CLI:
 * - включено (у CLI — `idleCompaction` в настройках и серверный флаг; у нас — «Настройки» → «Чат»);
 * - кеш часовой (подписка Claude; у ключей API он пять минут — не работает);
 * - таймер не опоздал больше чем на минуту (ноутбук спал — кеш, возможно, уже остыл: `lapsed`);
 * - контекст не меньше порога (200 тыс. токенов, не меньше 100 тыс.; маленький чат дешевле перечитать целиком);
 * - с тех пор не было нового запроса и агент не занят;
 * - лимит подписки не на исходе (статус лимита из потока — `allowed`).
 * Чего у CLI нет и что добавлено в окне: если таймер пропущен (сон, приложение закрыто), первое сообщение после простоя
 * сначала сжимает контекст (`chat/cacheRule.ts`, тот же порог).
 */
export const CACHE_TTL_MS = 60 * 60_000
/** доля срока кеша, на которой срабатывает таймер (CLI: 0.9, допустимо 0.5–0.95) */
export const FIRE_AT_FRACTION = 0.9
/** опоздание таймера, после которого сжатие не делается (CLI: 60 000 мс) */
export const LAPSE_MS = 60_000
/** порог контекста по умолчанию и нижняя граница (CLI: 200 000 и 100 000) */
export const MIN_TOKENS_DEFAULT = 200_000
export const MIN_TOKENS_FLOOR = 100_000

export interface IdleCompactSettings {
  enabled: boolean
  minTokens: number
  prompt: string
}

/** Когда срабатывает таймер после обращения к модели в `activityAt`. */
export function idleFireAt(activityAt: number, ttlMs = CACHE_TTL_MS, fraction = FIRE_AT_FRACTION): number {
  return activityAt + ttlMs * fraction
}

export const minTokensOf = (v: number | undefined) => Math.max(MIN_TOKENS_FLOOR, Number.isFinite(v) ? (v as number) : MIN_TOKENS_DEFAULT)

export type IdleSkip = 'disabled' | 'not_one_hour' | 'lapsed' | 'small' | 'newer_request' | 'busy' | 'near_limit'

export interface IdleState {
  settings: IdleCompactSettings | undefined
  hourCache: boolean
  /** на сколько таймер опоздал, мс */
  lateMs: number
  /** контекст по последнему замеру; не знаем — не сжимаем */
  tokens: number | undefined
  /** после взвода был новый запрос */
  newerRequest: boolean
  busy: boolean
  /** статус лимита из потока (`allowed`, `allowed_warning`, `rejected`); не знаем — считаем `allowed` */
  limitStatus: string | undefined
}

/** Почему не сжимать; можно — null. Порядок проверок — как у CLI. */
export function idleCompactSkip(s: IdleState): IdleSkip | null {
  if (!s.settings?.enabled) return 'disabled'
  if (!s.hourCache) return 'not_one_hour'
  if (s.lateMs > LAPSE_MS) return 'lapsed'
  if ((s.tokens ?? 0) < minTokensOf(s.settings.minTokens)) return 'small'
  if (s.newerRequest) return 'newer_request'
  if (s.busy) return 'busy'
  if (s.limitStatus !== undefined && s.limitStatus !== 'allowed') return 'near_limit'
  return null
}

/** Команда сжатия со своей инструкцией из настроек (одной строкой, не длиннее 2000 символов). */
export function compactCommand(prompt: string): string {
  const p = prompt.replace(/\s+/g, ' ').trim().slice(0, 2000)
  return p ? `/compact ${p}` : '/compact'
}

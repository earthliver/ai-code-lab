// Кеш промпта подписки и запасной путь сжатия. Основное сжатие — в движке, в простое на 54-й
// минуте, пока кеш тёплый (engine/sessions/idleCompact.ts — перенос `idleCompaction` Claude Code). Здесь — таймер кеша в
// чате и то, чего у Claude Code нет: таймер пропущен (ноутбук спал, приложение было закрыто), кеш уже остыл — первое
// сообщение сначала сжимает контекст, с тем же порогом размера.
import type { ProviderKind } from '@efpat/shared/agent'

export const CACHE_TTL_MS = 60 * 60 * 1000
/** на этой доле срока кеша движок сжимает контекст в простое (как у Claude Code) */
export const IDLE_FIRE_AT = 0.9

/** Часовой кеш — у подписки Claude; у ключей API он пять минут, таймер и сжатие там только мешали бы. */
export const hasHourCache = (provider: ProviderKind): boolean => provider === 'claude-subscription'

/** Сколько осталось до сброса кеша; время последнего обращения неизвестно — null. */
export function cacheLeftMs(activeAt: number | undefined, now: number, ttl = CACHE_TTL_MS): number | null {
  return activeAt ? ttl - (now - activeAt) : null
}

/** «мм:сс» до сброса; больше часа не бывает. */
export function cacheClock(leftMs: number): string {
  const s = Math.max(0, Math.ceil(leftMs / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

export interface AfterIdleInput {
  enabled: boolean
  minTokens: number
  activeAt: number | undefined
  now: number
  /** контекст по последнему замеру; не знаем — не сжимаем */
  tokens: number | undefined
  /** у чата есть прошлая переписка (сессия начата) */
  hasHistory: boolean
  text: string
}

/**
 * Сжать перед этим сообщением? Только если кеш уже остыл (сжатие в простое, значит, пропущено), контекст не меньше
 * порога и это не команда «/…», которую пользователь пишет сам.
 */
export function needsCompactAfterIdle(o: AfterIdleInput): boolean {
  if (!o.enabled || !o.hasHistory || !o.activeAt || o.text.trimStart().startsWith('/')) return false
  if ((o.tokens ?? 0) < o.minTokens) return false
  return o.now - o.activeAt >= CACHE_TTL_MS
}

/** Команда сжатия со своей инструкцией из настроек (одной строкой, не длиннее 2000 символов). */
export function compactCommand(prompt: string): string {
  const p = prompt.replace(/\s+/g, ' ').trim().slice(0, 2000)
  return p ? `/compact ${p}` : '/compact'
}

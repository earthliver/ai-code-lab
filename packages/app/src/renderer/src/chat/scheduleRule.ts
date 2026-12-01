import type { LimitsSnapshot, LimitWindow } from '@efpat/shared/agent'

/** Сообщение, отложенное до времени (параметр вкладки чата: переживает перезапуск приложения). */
export interface ScheduledSend {
  at: number
  text: string
}

/** «ЧЧ:ММ» (или «Ч.ММ») → ближайшее такое время: сегодня, если ещё не прошло, иначе завтра; null — не время. */
export function parseClock(s: string, now: number): number | null {
  const m = /^\s*(\d{1,2})[:.](\d{2})\s*$/.exec(s)
  if (!m) return null
  const h = Number(m[1])
  const min = Number(m[2])
  if (h > 23 || min > 59) return null
  const d = new Date(now)
  d.setHours(h, min, 0, 0)
  if (d.getTime() <= now) d.setDate(d.getDate() + 1)
  return d.getTime()
}

/** Завтра в указанный час (по местному времени). */
export function tomorrowAt(hour: number, now: number): number {
  const d = new Date(now)
  d.setDate(d.getDate() + 1)
  d.setHours(hour, 0, 0, 0)
  return d.getTime()
}

/**
 * Когда лимит подписки снова пустит: окна, заполненные почти до конца (от 95 %), — самый поздний их сброс; иначе —
 * сброс окна 5 часов. Плюс минута запаса: ровно в момент сброса сервер ещё может отказать. null — данных нет или сброс
 * уже прошёл.
 */
export function limitResetAt(limits: LimitsSnapshot | null, now: number): number | null {
  if (!limits) return null
  const live = [limits.fiveHour, limits.sevenDay].filter((w): w is LimitWindow & { resetsAt: number } => !!w?.resetsAt && w.resetsAt > now)
  const full = live.filter((w) => w.utilization >= 0.95)
  const five = limits.fiveHour?.resetsAt && limits.fiveHour.resetsAt > now ? limits.fiveHour.resetsAt : null
  const at = full.length ? Math.max(...full.map((w) => w.resetsAt)) : five
  return at ? at + 60_000 : null
}

/**
 * Время отправки прошло больше двух минут назад (приложение было закрыто) — само не уходит: за это время всё могло
 * измениться, решает пользователь.
 */
export function isOverdue(at: number, now: number): boolean {
  return now - at > 2 * 60_000
}

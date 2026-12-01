import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { LimitsSnapshot } from '@efpat/shared/agent'
import { isOverdue, limitResetAt, parseClock, tomorrowAt } from './scheduleRule'

const at = (h: number, m: number, dayShift = 0) => {
  const d = new Date(2026, 10, 10, h, m, 0, 0)
  d.setDate(d.getDate() + dayShift)
  return d.getTime()
}
const NOW = at(15, 0)
const MIN = 60_000

test('parseClock: сегодня, если ещё не прошло, иначе завтра; мусор — null', () => {
  assert.equal(parseClock('18:30', NOW), at(18, 30))
  assert.equal(parseClock(' 9.05 ', NOW), at(9, 5, 1))
  assert.equal(parseClock('15:00', NOW), at(15, 0, 1))
  for (const bad of ['', '25:00', '12:60', 'полшестого', '1830']) assert.equal(parseClock(bad, NOW), null, bad)
})

test('tomorrowAt: завтра в указанный час', () => {
  assert.equal(tomorrowAt(9, NOW), at(9, 0, 1))
})

test('limitResetAt: почти полное окно — его сброс, иначе сброс 5ч; плюс минута', () => {
  const snap = (five: number, fiveAt: number, seven: number, sevenAt: number): LimitsSnapshot => ({
    source: 'stream',
    fiveHour: { utilization: five, resetsAt: fiveAt },
    sevenDay: { utilization: seven, resetsAt: sevenAt },
    fetchedAt: NOW,
  })
  // упёрлись в 5ч
  assert.equal(limitResetAt(snap(1, at(16, 30), 0.4, at(18, 0, 2)), NOW), at(16, 30) + MIN)
  // упёрлись в неделю — ждать её
  assert.equal(limitResetAt(snap(0.3, at(16, 30), 0.99, at(18, 0, 2)), NOW), at(18, 0, 2) + MIN)
  // оба окна полные — самый поздний сброс
  assert.equal(limitResetAt(snap(0.97, at(16, 30), 0.96, at(18, 0, 2)), NOW), at(18, 0, 2) + MIN)
  // ни одно не полное — сброс 5ч
  assert.equal(limitResetAt(snap(0.5, at(16, 30), 0.5, at(18, 0, 2)), NOW), at(16, 30) + MIN)
  // данных нет или сброс прошёл
  assert.equal(limitResetAt(null, NOW), null)
  assert.equal(limitResetAt(snap(1, at(14, 0), 0.2, at(14, 0)), NOW), null)
})

test('isOverdue: больше двух минут после времени отправки', () => {
  assert.equal(isOverdue(NOW - MIN, NOW), false)
  assert.equal(isOverdue(NOW - 3 * MIN, NOW), true)
  assert.equal(isOverdue(NOW + MIN, NOW), false)
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CACHE_TTL_MS, cacheClock, cacheLeftMs, compactCommand, hasHourCache, needsCompactAfterIdle } from './cacheRule'

test('кеш: остаток и часы', () => {
  assert.equal(cacheLeftMs(undefined, 1000), null)
  assert.equal(cacheLeftMs(1000, 1000 + 60_000), CACHE_TTL_MS - 60_000)
  assert.equal(cacheClock(CACHE_TTL_MS), '60:00')
  assert.equal(cacheClock(61_500), '1:02')
  assert.equal(cacheClock(-5), '0:00')
  assert.equal(hasHourCache('claude-subscription'), true)
  assert.equal(hasHourCache('anthropic-api'), false)
})

test('запасной путь: только после сброса кеша, при большом контексте и не для команд', () => {
  const base = { enabled: true, minTokens: 200_000, activeAt: 1, now: 1 + CACHE_TTL_MS, tokens: 250_000, hasHistory: true, text: 'привет' }
  assert.equal(needsCompactAfterIdle(base), true)
  // кеш ещё тёплый — сжатие в простое движок сделает сам (или уже сделал)
  assert.equal(needsCompactAfterIdle({ ...base, now: base.now - 1 }), false)
  assert.equal(needsCompactAfterIdle({ ...base, tokens: 199_999 }), false)
  assert.equal(needsCompactAfterIdle({ ...base, tokens: undefined }), false)
  assert.equal(needsCompactAfterIdle({ ...base, enabled: false }), false)
  assert.equal(needsCompactAfterIdle({ ...base, hasHistory: false }), false)
  assert.equal(needsCompactAfterIdle({ ...base, activeAt: undefined }), false)
  assert.equal(needsCompactAfterIdle({ ...base, text: '  /compact коротко' }), false)
})

test('инструкция сжатия одной строкой', () => {
  assert.equal(compactCommand(''), '/compact')
  assert.equal(compactCommand('  сохрани решения\n и открытые вопросы  '), '/compact сохрани решения и открытые вопросы')
  assert.equal(compactCommand('x'.repeat(3000)).length, '/compact '.length + 2000)
})

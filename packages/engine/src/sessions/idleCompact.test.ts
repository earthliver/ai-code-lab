import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CACHE_TTL_MS, compactCommand, idleCompactSkip, idleFireAt, minTokensOf, type IdleState } from './idleCompact'

const ok: IdleState = {
  settings: { enabled: true, minTokens: 200_000, prompt: '' },
  hourCache: true,
  lateMs: 0,
  tokens: 250_000,
  newerRequest: false,
  busy: false,
  limitStatus: 'allowed',
}

test('таймер — на 90% срока кеша: при часовом кеше 54-я минута', () => {
  assert.equal(idleFireAt(1000), 1000 + 54 * 60_000)
  assert.equal(idleFireAt(0, CACHE_TTL_MS, 0.5), 30 * 60_000)
})

test('условия как у CLI: всё в порядке — сжимать', () => {
  assert.equal(idleCompactSkip(ok), null)
  assert.equal(idleCompactSkip({ ...ok, limitStatus: undefined }), null)
})

test('условия как у CLI: каждая причина отказа', () => {
  assert.equal(idleCompactSkip({ ...ok, settings: undefined }), 'disabled')
  assert.equal(idleCompactSkip({ ...ok, settings: { ...ok.settings!, enabled: false } }), 'disabled')
  assert.equal(idleCompactSkip({ ...ok, hourCache: false }), 'not_one_hour')
  // ноутбук спал: таймер опоздал больше минуты — кеш мог остыть
  assert.equal(idleCompactSkip({ ...ok, lateMs: 60_001 }), 'lapsed')
  assert.equal(idleCompactSkip({ ...ok, lateMs: 60_000 }), null)
  assert.equal(idleCompactSkip({ ...ok, tokens: 199_999 }), 'small')
  assert.equal(idleCompactSkip({ ...ok, tokens: undefined }), 'small')
  assert.equal(idleCompactSkip({ ...ok, newerRequest: true }), 'newer_request')
  assert.equal(idleCompactSkip({ ...ok, busy: true }), 'busy')
  assert.equal(idleCompactSkip({ ...ok, limitStatus: 'allowed_warning' }), 'near_limit')
})

test('порог контекста не ниже 100 тыс., по умолчанию 200 тыс.', () => {
  assert.equal(minTokensOf(undefined), 200_000)
  assert.equal(minTokensOf(50_000), 100_000)
  assert.equal(minTokensOf(300_000), 300_000)
  assert.equal(idleCompactSkip({ ...ok, settings: { ...ok.settings!, minTokens: 10 }, tokens: 120_000 }), null)
})

test('команда сжатия: инструкция одной строкой', () => {
  assert.equal(compactCommand(''), '/compact')
  assert.equal(compactCommand('  сохрани решения\n и вопросы '), '/compact сохрани решения и вопросы')
})

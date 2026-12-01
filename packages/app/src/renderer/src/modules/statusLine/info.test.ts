import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { LimitsSnapshot } from '@efpat/shared/agent'
import { statusFor, type StatusInput } from './info'

const look = { preset: 'compact' as const, warnPercent: 70, errorPercent: 90 }
const NOW = Date.UTC(2026, 10, 20, 12)
const global: LimitsSnapshot = { source: 'oauth-usage', fiveHour: { utilization: 0.42, resetsAt: NOW + 3600_000 }, sevenDay: { utilization: 0.95, resetsAt: NOW + 86400_000 }, fetchedAt: NOW }
const base: StatusInput = { target: null, global, look, now: NOW }

test('основной вход Claude: шаблон и общие лимиты, подсветка по порогам строки', () => {
  const r = statusFor({ ...base, target: { provider: 'claude-subscription', main: true, model: 'claude-opus-5-5', context: { used: 500_000, window: 1_000_000 } } })
  assert.match(r.model!.text, /Opus/)
  assert.match(r.model!.text, /50%/)
  assert.equal(r.limits!.text, '5ч 42% · 7д 95%')
  assert.equal(r.limits!.kind, 'error', '95 % ≥ порога 90')
  // пороги — из настроек строки, а не зашитые 0,7 / 0,9
  assert.equal(statusFor({ ...base, look: { ...look, errorPercent: 99 } }).limits!.kind, 'warning')
})

test('без вкладки чата — журнал сессии; лимиты не пришли — заглушка', () => {
  const r = statusFor({ ...base, global: null, journal: { model: 'claude-sonnet-5-5', used: 100_000, window: 200_000 } })
  assert.match(r.model!.text, /Sonnet/)
  assert.match(r.limits!.text, /ждём/)
})

test('Codex: своя модель, контекст и лимиты 5 ч / неделя этого чата', () => {
  const codex: LimitsSnapshot = { source: 'codex', fiveHour: { utilization: 0.12 }, sevenDay: { utilization: 0.03 }, fetchedAt: NOW }
  const r = statusFor({ ...base, target: { provider: 'codex-chatgpt', main: false, model: 'gpt-6.2-sol', context: { used: 34_000, window: 100_000 }, limits: codex } })
  assert.equal(r.model!.text, 'Codex · gpt-6.2-sol · 34%')
  assert.equal(r.limits!.text, 'Codex 5ч 12% · нед 3%')
  assert.match(statusFor({ ...base, target: { provider: 'codex-chatgpt', main: false } }).limits!.text, /придут с ответом/)
})

test('доп. аккаунт Claude: лимиты из его чата, общие не подставляются', () => {
  const own: LimitsSnapshot = { source: 'stream', accountId: 'acc-2', fiveHour: { utilization: 0.5 }, sevenDay: { utilization: 0.1 }, fetchedAt: NOW }
  const r = statusFor({ ...base, target: { provider: 'claude-subscription', main: false, accountLabel: 'Работа', model: 'claude-opus-5-5', limits: own } })
  assert.equal(r.limits!.text, 'Работа: 5ч 50% · 7д 10%')
  assert.match(r.model!.text, /^Работа · /)
  assert.match(statusFor({ ...base, target: { provider: 'claude-subscription', main: false, accountLabel: 'Работа' } }).limits!.text, /Работа: лимиты придут/)
})

test('Grok — без лимитов, со стоимостью-оценкой; ключ API — стоимость вкладки; локальная — без лимитов', () => {
  const grok = statusFor({ ...base, target: { provider: 'grok-subscription', main: false, model: 'grok-5', costUsd: 0.1234 } })
  assert.equal(grok.limits!.text, 'Grok · вкладка ≈$0.12')
  assert.match(grok.limits!.tooltip, /не сообщает лимиты/)
  assert.match(statusFor({ ...base, target: { provider: 'grok-subscription', main: false } }).limits!.text, /не сообщает/)
  const api = statusFor({ ...base, target: { provider: 'anthropic-api', main: false, accountLabel: 'Ключ отдела', model: 'claude-sonnet-5-5', costUsd: 1.5 } })
  assert.equal(api.limits!.text, 'вкладка $1.50')
  assert.match(api.model!.text, /^Ключ отдела · /)
  assert.equal(statusFor({ ...base, target: { provider: 'openai-api', main: false } }).limits, null, 'стоимости нет — нечего показывать')
  const local = statusFor({ ...base, target: { provider: 'local-openai', main: false, model: 'qwen3' } })
  assert.equal(local.limits, null)
  assert.match(local.model!.text, /локальная/)
})

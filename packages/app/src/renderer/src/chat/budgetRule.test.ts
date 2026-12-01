import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { LimitsSnapshot } from '@efpat/shared/agent'
import { budgetAsk, type BudgetInput } from './budgetRule'

const NOW = 1_800_000_000_000
const HOUR = 3_600_000

const limits = (five: number, seven: number, fiveReset = NOW + HOUR, sevenReset = NOW + 48 * HOUR): LimitsSnapshot => ({
  source: 'oauth-usage',
  fiveHour: { utilization: five, resetsAt: fiveReset },
  sevenDay: { utilization: seven, resetsAt: sevenReset },
  fetchedAt: NOW,
})

const base = (o: Partial<BudgetInput> = {}): BudgetInput => ({
  chatId: 'c1',
  subscription: true,
  limits: limits(0.5, 0.3),
  limitPercent: 90,
  costUsd: 0,
  now: NOW,
  confirmed: new Set(),
  ...o,
})

test('budgetAsk: ниже порога — не спрашивает', () => {
  assert.equal(budgetAsk(base()), null)
  assert.equal(budgetAsk(base({ limits: limits(0.894, 0.2) })), null)
})

test('budgetAsk: окно 5ч или 7д на пороге — спрашивает, по худшему', () => {
  const a = budgetAsk(base({ limits: limits(0.9, 0.2) }))
  assert.equal(a?.kind, 'limit')
  assert.equal(a?.kind === 'limit' && a.window, '5h')
  assert.equal(a?.kind === 'limit' && a.percent, 90)
  const b = budgetAsk(base({ limits: limits(0.92, 0.97) }))
  assert.equal(b?.kind === 'limit' && b.window, '7d')
  // одно «Отправить» подтверждает оба окна: следом про 5ч не спросит
  assert.equal(b?.keys.length, 2)
  assert.equal(budgetAsk(base({ limits: limits(0.92, 0.97), confirmed: new Set(b!.keys) })), null)
})

test('budgetAsk: подтверждённое окно не спрашивается до сброса, новое окно — снова', () => {
  const first = budgetAsk(base({ limits: limits(0.95, 0.2) }))!
  assert.equal(budgetAsk(base({ limits: limits(0.97, 0.2), confirmed: new Set([first.key]) })), null)
  // окно сбросилось и снова заполнилось — другое время сброса, другой ключ
  const next = budgetAsk(base({ limits: limits(0.95, 0.2, NOW + 5 * HOUR), confirmed: new Set([first.key]) }))
  assert.equal(next?.kind, 'limit')
})

test('budgetAsk: окно, чьё время сброса прошло, и выключенный порог не считаются', () => {
  assert.equal(budgetAsk(base({ limits: limits(0.99, 0.2, NOW - 1) })), null)
  assert.equal(budgetAsk(base({ limits: limits(0.99, 0.99), limitPercent: 0 })), null)
  assert.equal(budgetAsk(base({ limits: null })), null)
})

test('budgetAsk: лимиты — только у чата на подписке основного входа', () => {
  assert.equal(budgetAsk(base({ subscription: false, limits: limits(0.99, 0.99) })), null)
})

test('budgetAsk: стоимость чата по ключу — вопрос на каждой ступени порога', () => {
  const o = { subscription: false, costUsd: 10 }
  assert.equal(budgetAsk(base({ ...o, apiCost: 9.99 })), null)
  const a = budgetAsk(base({ ...o, apiCost: 10.4 }))
  assert.equal(a?.kind, 'cost')
  assert.equal(a?.kind === 'cost' && a.threshold, 10)
  assert.equal(budgetAsk(base({ ...o, apiCost: 15, confirmed: new Set([a!.key]) })), null)
  const b = budgetAsk(base({ ...o, apiCost: 21, confirmed: new Set([a!.key]) }))
  assert.equal(b?.kind === 'cost' && b.threshold, 20)
  // порог 0 — выключен; у другого чата — своя ступень
  assert.equal(budgetAsk(base({ subscription: false, costUsd: 0, apiCost: 500 })), null)
  assert.equal(budgetAsk(base({ ...o, chatId: 'c2', apiCost: 12, confirmed: new Set([a!.key]) }))?.kind, 'cost')
})

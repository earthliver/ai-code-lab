import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addSpend, dayKey, lastDays, parseSpendLog, spendKind } from './spendRule'

const NOW = new Date(2026, 10, 10, 15, 0).getTime()
const DAY = 86_400_000

test('spendKind: ключи — факт, подписки — оценка, локальные не считаются', () => {
  assert.equal(spendKind('anthropic-api'), 'api')
  assert.equal(spendKind('openai-api'), 'api')
  assert.equal(spendKind('claude-subscription'), 'sub')
  assert.equal(spendKind('local-openai'), null)
})

test('addSpend: копит по местной дате и виду, мусор не считает, старые дни выбрасывает', () => {
  let log = addSpend({}, NOW, 'sub', 0.5)
  log = addSpend(log, NOW + 60_000, 'sub', 0.25)
  log = addSpend(log, NOW, 'api', 1)
  log = addSpend(log, NOW, 'api', -3)
  log = addSpend(log, NOW, 'api', Number.NaN)
  assert.deepEqual(log[dayKey(NOW)], { sub: 0.75, api: 1 })
  const old = addSpend({ '2026-01-01': { sub: 9, api: 9 } }, NOW, 'sub', 1)
  assert.equal(old['2026-01-01'], undefined)
})

test('lastDays: с сегодняшнего назад, пустые дни нулями', () => {
  const log = addSpend(addSpend({}, NOW, 'sub', 2), NOW - 2 * DAY, 'api', 3)
  const days = lastDays(log, NOW, 3)
  assert.deepEqual(days.map((d) => [d.sub, d.api]), [[2, 0], [0, 0], [0, 3]])
  assert.equal(days[0]!.day, '2026-11-10')
})

test('parseSpendLog: битое и чужое — пустой журнал', () => {
  assert.deepEqual(parseSpendLog(null), {})
  assert.deepEqual(parseSpendLog('{oops'), {})
  assert.deepEqual(parseSpendLog('[1,2]'), {})
  assert.deepEqual(parseSpendLog('{"2026-11-10":{"sub":"1.5","api":2},"x":{"sub":1}}'), { '2026-11-10': { sub: 1.5, api: 2 } })
})

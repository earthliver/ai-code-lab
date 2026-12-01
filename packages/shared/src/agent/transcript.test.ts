import { test } from 'node:test'
import assert from 'node:assert/strict'
import { TranscriptBuilder } from './transcript'
import type { AgentEvent } from './events'

function feed(events: AgentEvent[]): TranscriptBuilder {
  const b = new TranscriptBuilder()
  events.forEach((event, i) => b.apply({ sessionId: 'c1', seq: i + 1, ts: 1_700_000_000_000 + i, event }))
  return b
}

const started = (nativeId: string): AgentEvent => ({
  type: 'session.started',
  nativeId,
  model: 'claude-opus-5-5',
  cwd: 'C:\\tmp',
  mode: 'default',
  tools: [],
  slashCommands: [],
  skills: [],
  mcp: [],
})
const done = (turnId: string, costUsd: number): AgentEvent => ({ type: 'turn.completed', turnId, stop: 'end_turn', durationMs: 1000, costUsd })

test('стоимость хода — прирост счётчика процесса; после перезапуска процесса счёт не теряется', () => {
  const b = feed([started('s1'), done('t1', 0.3), done('t2', 0.35), started('s1'), done('t3', 0.02), done('t4', 0.05)])
  const turns = b.items.filter((i) => i.kind === 'turn').map((i) => (i.kind === 'turn' ? Number(i.costUsd?.toFixed(3)) : 0))
  assert.deepEqual(turns, [0.3, 0.05, 0.02, 0.03])
  assert.equal(Number(b.costUsd?.toFixed(3)), 0.4)
})

test('режим: из init, затем из mode.changed (одобрение плана)', () => {
  const b = feed([started('s1'), { type: 'mode.changed', mode: 'plan' }])
  assert.equal(b.mode, 'plan')
  b.apply({ sessionId: 'c1', seq: 10, ts: 0, event: { type: 'mode.changed', mode: 'acceptEdits' } })
  assert.equal(b.mode, 'acceptEdits')
})

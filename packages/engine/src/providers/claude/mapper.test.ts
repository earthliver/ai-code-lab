import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { TranscriptBuilder, type AgentEvent } from '@efpat/shared/agent'
import { ClaudeMapper, flattenToolResult, limitsFromStream, mapCommands, toolKindOf } from './mapper'

const fixture = readFileSync(join(import.meta.dirname, '..', '..', '..', 'fixtures', 'claude-sdk-turns.jsonl'), 'utf8')
  .trim()
  .split('\n')
  .map((l) => JSON.parse(l))

function run(): { events: AgentEvent[]; builder: TranscriptBuilder } {
  const mapper = new ClaudeMapper()
  const builder = new TranscriptBuilder()
  const events: AgentEvent[] = []
  let seq = 0
  for (const m of fixture) {
    for (const e of mapper.map(m)) {
      events.push(e)
      builder.apply({ sessionId: 's', seq: ++seq, ts: Date.now(), event: e })
    }
  }
  return { events, builder }
}

test('запись настоящей сессии SDK превращается в ленту', () => {
  const { events, builder } = run()
  assert.ok(events.some((e) => e.type === 'session.started' && e.apiKeySource === 'none'))
  const tools = builder.items.filter((i) => i.kind === 'tool')
  const write = tools.find((t) => t.kind === 'tool' && t.name === 'Write')
  assert.ok(write && write.kind === 'tool')
  assert.equal(write.status, 'done')
  assert.equal(write.inputPartial, false)
  assert.deepEqual((write.input as { content: string }).content, 'привет')
  assert.ok(write.result?.text?.includes('File created successfully'))
  const ask = tools.find((t) => t.kind === 'tool' && t.name === 'AskUserQuestion')
  assert.ok(ask, 'вызов AskUserQuestion в ленте')
  const texts = builder.items.filter((i) => i.kind === 'text').map((i) => (i.kind === 'text' ? i.text : ''))
  assert.ok(texts.some((t) => t.includes('синий')), 'финальный ответ про выбранный цвет')
  assert.ok(texts.every((t) => t.length > 0))
  assert.equal(builder.items.filter((i) => i.kind === 'turn').length, 2)
  assert.ok(builder.items.filter((i) => i.kind === 'text' && i.streaming).length === 0, 'после хода ничего не «идёт»')
  assert.ok(events.some((e) => e.type === 'limits.updated'))
  assert.ok(builder.costUsd && builder.costUsd > 0)
})

test('потоковый текст и финальный ложатся в один элемент', () => {
  const m = new ClaudeMapper()
  const b = new TranscriptBuilder()
  let seq = 0
  const feed = (msg: Record<string, unknown>) => m.map(msg).forEach((e) => b.apply({ sessionId: 's', seq: ++seq, ts: 0, event: e }))
  feed({ type: 'stream_event', api_message_id: 'm1', event: { type: 'message_start', message: { id: 'm1' } } })
  feed({ type: 'stream_event', api_message_id: 'm1', event: { type: 'content_block_start', index: 0, content_block: { type: 'text' } } })
  feed({ type: 'stream_event', api_message_id: 'm1', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'При' } } })
  feed({ type: 'stream_event', api_message_id: 'm1', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'вет' } } })
  assert.equal(b.items.length, 1)
  assert.equal(b.items[0]!.kind === 'text' && b.items[0]!.text, 'Привет')
  feed({ type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'Привет!' }] } })
  assert.equal(b.items.length, 1)
  assert.equal(b.items[0]!.kind === 'text' && b.items[0]!.text, 'Привет!')
  assert.equal(b.items[0]!.kind === 'text' && b.items[0]!.streaming, false)
})

test('действия субагента вкладываются под его вызов', () => {
  const m = new ClaudeMapper()
  const b = new TranscriptBuilder()
  let seq = 0
  const feed = (msg: Record<string, unknown>) => m.map(msg).forEach((e) => b.apply({ sessionId: 's', seq: ++seq, ts: 0, event: e }))
  feed({ type: 'assistant', message: { id: 'a1', content: [{ type: 'tool_use', id: 'tu_agent', name: 'Agent', input: { description: 'поиск' } }] } })
  feed({ type: 'assistant', parent_tool_use_id: 'tu_agent', message: { id: 'a2', content: [{ type: 'tool_use', id: 'tu_grep', name: 'Grep', input: { pattern: 'x' } }] } })
  feed({ type: 'system', subtype: 'task_started', task_id: 't1', tool_use_id: 'tu_agent', description: 'поиск', subagent_type: 'Explore' })
  assert.equal(b.items.length, 1)
  assert.equal(b.children.get('tu_agent')?.length, 1)
  assert.equal(b.subagents.get('tu_agent')?.agentType, 'Explore')
})

test('прерывание: идущие инструменты помечаются остановленными', () => {
  const m = new ClaudeMapper()
  const b = new TranscriptBuilder()
  let seq = 0
  const feed = (msg: Record<string, unknown>) => m.map(msg).forEach((e) => b.apply({ sessionId: 's', seq: ++seq, ts: 0, event: e }))
  feed({ type: 'assistant', message: { id: 'a1', content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'sleep 100' } }] } })
  m.interrupted = true
  feed({ type: 'result', subtype: 'error_during_execution', is_error: true, usage: {}, duration_ms: 10 })
  const tool = b.items.find((i) => i.kind === 'tool')
  assert.equal(tool?.kind === 'tool' && tool.status, 'stopped')
  const turn = b.items.find((i) => i.kind === 'turn')
  assert.equal(turn?.kind === 'turn' && turn.stop, 'interrupted')
  assert.ok(!b.items.some((i) => i.kind === 'error'), 'прерывание пользователем — не ошибка')
})

test('вспомогательные функции', () => {
  assert.equal(toolKindOf('mcp__jira__search'), 'mcp')
  assert.equal(toolKindOf('PowerShell'), 'shell')
  assert.equal(flattenToolResult([{ type: 'text', text: '\u001b[32mok\u001b[0m' }, { type: 'image' }]).text, 'ok\n[изображение]')
  const snap = limitsFromStream({ unifiedWindows: { five_hour: { utilization: 0.19, resetsAt: 1791982200 }, seven_day: { utilization: 0.2 } } })
  assert.equal(snap?.fiveHour?.utilization, 0.19)
  assert.equal(snap?.fiveHour?.resetsAt, 1791982200000)
})

test('команды «/»: рукопожатие и commands_changed — с описаниями, без дублей и «/»', () => {
  const list = mapCommands([
    { name: 'compact', description: 'Clear history but keep a summary', argumentHint: '<instructions>', builtin: true },
    { name: '/handoff', description: 'Handoff document', argumentHint: '' },
    { name: 'handoff', description: 'duplicate' },
    { name: '' },
  ])
  assert.deepEqual(list, [
    { name: 'compact', description: 'Clear history but keep a summary', argumentHint: '<instructions>', builtin: true },
    { name: 'handoff', description: 'Handoff document', argumentHint: undefined, builtin: undefined },
  ])
  const b = new TranscriptBuilder()
  const events = new ClaudeMapper().map({ type: 'system', subtype: 'commands_changed', commands: [{ name: 'vacations', description: 'Отпуска' }], uuid: 'u', session_id: 's' } as never)
  for (const [i, e] of events.entries()) b.apply({ sessionId: 's', seq: i + 1, ts: Date.now(), event: e })
  assert.deepEqual(b.commands?.map((c) => c.name), ['vacations'])
})

test('занятость процесса: свой ход CLI и фоновые задачи (без ambient), не только ход пользователя', () => {
  const m = new ClaudeMapper()
  const sys = (x: object) => m.map({ type: 'system', uuid: 'u', session_id: 's', ...x } as never)
  assert.equal(m.busy, false)
  // отчёт субагента: CLI сам начал ход — ход пользователя давно кончился
  assert.deepEqual(sys({ subtype: 'session_state_changed', state: 'running' }), [{ type: 'session.state', state: 'running' }])
  assert.equal(m.busy, true)
  sys({ subtype: 'session_state_changed', state: 'requires_action' })
  assert.equal(m.busy, true)
  sys({ subtype: 'session_state_changed', state: 'idle' })
  assert.equal(m.busy, false)
  // ход кончился, а субагент или фоновая команда ещё работают
  assert.deepEqual(sys({ subtype: 'background_tasks_changed', tasks: [{ task_id: 'a1', task_type: 'local_agent', description: 'F8' }] }), [])
  assert.equal(m.busy, true)
  sys({ subtype: 'background_tasks_changed', tasks: [{ task_id: 'w1', task_type: 'monitor', description: 'наблюдатель', ambient: true }] })
  assert.equal(m.busy, false, 'наблюдатель — не работа')
  sys({ subtype: 'background_tasks_changed', tasks: [] })
  assert.equal(m.busy, false)
})

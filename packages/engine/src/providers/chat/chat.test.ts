import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentEvent } from '@efpat/shared/agent'
import { startFakeLlm } from '../../testing/fakeLlm'
import { TranscriptStore } from '../../transcripts/store'
import { ChatSession } from './session'
import { AnthropicBackend, anthropicCost, checkAnthropicKey } from './anthropic'
import { OpenAiBackend, checkOpenAiCompatible } from './openai'
import type { ChatBackend } from './types'

function collector() {
  const events: AgentEvent[] = []
  let waiters: (() => void)[] = []
  const emit = (e: AgentEvent) => {
    events.push(e)
    waiters.forEach((w) => w())
  }
  const until = async (pred: (e: AgentEvent[]) => boolean, ms = 5000) => {
    const t0 = Date.now()
    while (!pred(events)) {
      if (Date.now() - t0 > ms) throw new Error(`не дождались: ${JSON.stringify(events.map((e) => e.type))}`)
      await new Promise<void>((r) => {
        waiters.push(r)
        setTimeout(r, 50)
      })
      waiters = []
    }
  }
  const turns = () => events.filter((e) => e.type === 'turn.completed').length
  return { events, emit, until, turns }
}

const textOf = (events: AgentEvent[]) =>
  events
    .filter((e): e is Extract<AgentEvent, { type: 'text.final' }> => e.type === 'text.final')
    .map((e) => e.text)
    .join('|')

test('Anthropic API: поток текста и мышления, стоимость, журнал, продолжение и форк', async () => {
  const llm = await startFakeLlm()
  const dir = mkdtempSync(join(tmpdir(), 'efpat-chat-'))
  try {
    const store = new TranscriptStore(dir)
    const backend = new AnthropicBackend({ apiKey: 'sk-ant-test-key-123456', baseURL: llm.url, fetch: globalThis.fetch })
    llm.replies.push({ text: 'Привет! Чем помочь?', thinking: 'Пользователь здоровается.' })
    const c = collector()
    const s = new ChatSession({ provider: 'anthropic-api', accountId: 'acc-1', accountLabel: 'Claude API', model: 'claude-opus-5-5', effort: 'high', cwd: 'C:\\x' }, backend, store, c.emit)
    s.start()
    assert.equal(c.events[0]!.type, 'session.started')
    s.send({ text: 'Привет' })
    await c.until(() => c.turns() === 1)
    assert.equal(textOf(c.events), 'Привет! Чем помочь?')
    assert.ok(c.events.some((e) => e.type === 'thinking.final' && e.text === 'Пользователь здоровается.'))
    const body = llm.bodies[0] as {
      model: string
      output_config?: { effort: string }
      thinking?: { type: string }
      fallbacks?: string
      cache_control?: { type: string }
      system: { text: string }[]
    }
    assert.equal(body.model, 'claude-opus-5-5')
    assert.deepEqual(body.cache_control, { type: 'ephemeral' }, 'история — из кеша: автоматическая метка на запросе')
    assert.equal(body.output_config?.effort, 'high')
    assert.equal(body.thinking?.type, 'adaptive')
    assert.equal(body.fallbacks, 'default', 'Opus 5.x — запасная модель при отказе')
    assert.match(String(llm.headers[0]!['anthropic-beta']), /server-side-fallback-2026-07-01/)
    assert.equal(llm.headers[0]!['x-api-key'], 'sk-ant-test-key-123456')
    const done = c.events.find((e) => e.type === 'turn.completed') as Extract<AgentEvent, { type: 'turn.completed' }>
    assert.equal(done.stop, 'end_turn')
    assert.ok(done.costUsd && done.costUsd > 0, 'стоимость хода посчитана')

    // второй ход — история уходит целиком
    llm.replies.push({ text: 'Второй ответ' })
    s.send({ text: 'Ещё вопрос' })
    await c.until(() => c.turns() === 2)
    const msgs = (llm.bodies[1] as { messages: { role: string; content: unknown }[] }).messages
    assert.deepEqual(
      msgs.map((m) => m.role),
      ['user', 'assistant', 'user'],
    )
    assert.equal(msgs[1]!.content, 'Привет! Чем помочь?')

    // журнал: meta + 2×(user, assistant), ключа в нём нет
    const file = store.find(s.nativeId, 'anthropic-api')!
    const raw = readFileSync(file, 'utf8')
    assert.ok(!raw.includes('sk-ant-test'), 'ключ не пишется в журнал')
    const lines = raw.trim().split('\n').map((l) => JSON.parse(l))
    assert.deepEqual(
      lines.map((l) => l.t),
      ['meta', 'user', 'assistant', 'user', 'assistant'],
    )
    assert.equal(lines[2].thinking, 'Пользователь здоровается.')
    assert.ok(lines[2].usage.input > 0)

    // продолжение: история в ленте и в следующем запросе
    const c2 = collector()
    const s2 = new ChatSession({ provider: 'anthropic-api', model: 'claude-sonnet-5-5', cwd: 'C:\\x', resume: s.nativeId }, backend, store, c2.emit)
    s2.start()
    assert.equal(c2.events.filter((e) => e.type === 'user.message').length, 2, 'прошлые запросы в ленте')
    s2.send({ text: 'Третий' })
    await c2.until(() => c2.turns() === 1)
    assert.equal((llm.bodies[2] as { messages: unknown[] }).messages.length, 5)
    assert.equal((llm.bodies[2] as { fallbacks?: string }).fallbacks, undefined, 'у Sonnet запасной модели нет')

    // продолжение без показа истории (окно переподключилось — лента уже есть)
    const c3 = collector()
    new ChatSession({ provider: 'anthropic-api', model: 'claude-opus-5-5', cwd: 'C:\\x', resume: s.nativeId, replay: false }, backend, store, c3.emit).start()
    assert.equal(c3.events.filter((e) => e.type === 'user.message').length, 0)

    // форк с первого ответа: в новом журнале только первая пара
    const firstAnswer = lines[2].id as string
    const c4 = collector()
    const f = new ChatSession({ provider: 'anthropic-api', model: 'claude-opus-5-5', cwd: 'C:\\x', fork: { id: s.nativeId, at: firstAnswer } }, backend, store, c4.emit)
    f.start()
    assert.notEqual(f.nativeId, s.nativeId)
    const forked = readFileSync(store.find(f.nativeId)!, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    assert.deepEqual(
      forked.map((l) => l.t),
      ['meta', 'user', 'assistant'],
    )
    assert.equal(forked[0].forkOf.id, s.nativeId)
  } finally {
    await llm.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Anthropic API: ключ не принят, отказ модели, усилие у Haiku 5.5 и без него у Haiku 4.5', async () => {
  const llm = await startFakeLlm()
  const dir = mkdtempSync(join(tmpdir(), 'efpat-chat-'))
  try {
    const store = new TranscriptStore(dir)
    const backend = new AnthropicBackend({ apiKey: 'sk-ant-test', baseURL: llm.url, fetch: globalThis.fetch })
    llm.replies.push({ status: 401, errorBody: JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }) })
    const c = collector()
    const s = new ChatSession({ provider: 'anthropic-api', model: 'claude-haiku-5-5', effort: 'high', cwd: 'C:\\x' }, backend, store, c.emit)
    s.start()
    s.send({ text: 'тест' })
    await c.until(() => c.turns() === 1)
    const err = c.events.find((e) => e.type === 'error') as Extract<AgentEvent, { type: 'error' }>
    assert.equal(err.code, 'AUTH_EXPIRED')
    assert.match(err.message, /ключ не принят/)
    const b = llm.bodies[0] as { output_config?: { effort?: string }; thinking?: { type?: string }; fallbacks?: unknown }
    assert.equal(b.output_config?.effort, 'high', 'Haiku 5.5 — с усилием')
    assert.equal(b.thinking?.type, 'adaptive')
    assert.equal(b.fallbacks, undefined, 'у Haiku запасной модели нет')
    llm.replies.push({ text: 'ok' })
    const old = collector()
    const s45 = new ChatSession({ provider: 'anthropic-api', model: 'claude-haiku-4-5', effort: 'high', cwd: 'C:\\x' }, backend, store, old.emit)
    s45.start()
    s45.send({ text: 'тест' })
    await old.until(() => old.turns() === 1)
    const b45 = llm.bodies[1] as { output_config?: unknown; thinking?: unknown }
    assert.equal(b45.output_config, undefined, 'Haiku 4.5 усилие не принимает')
    assert.equal(b45.thinking, undefined)

    llm.replies.push({ text: '', stop: 'refusal' })
    s.send({ text: 'опасное' })
    await c.until(() => c.turns() === 2)
    const last = c.events.filter((e) => e.type === 'turn.completed').at(-1) as Extract<AgentEvent, { type: 'turn.completed' }>
    assert.equal(last.stop, 'refusal')
    assert.ok(c.events.some((e) => e.type === 'notice' && /отказалась/.test(e.text)))

    assert.equal((await checkAnthropicKey('sk-ant-good', globalThis.fetch, llm.url)).ok, true)
    const bad = await checkAnthropicKey('sk-ant-bad', globalThis.fetch, llm.url)
    assert.equal(bad.ok, false)
    assert.match(bad.message, /401/)
  } finally {
    await llm.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('OpenAI-совместимый сервер: поток, мышление, <think>, модели, Stop и очередь', async () => {
  const llm = await startFakeLlm()
  const dir = mkdtempSync(join(tmpdir(), 'efpat-chat-'))
  try {
    const store = new TranscriptStore(dir)
    const backend = new OpenAiBackend({ provider: 'local-openai', baseUrl: `${llm.url}/v1`, label: 'Ollama', fetch: globalThis.fetch })
    llm.replies.push({ text: '<think>размышляю</think>Ответ локальной модели', thinking: 'поле reasoning' })
    const c = collector()
    const s = new ChatSession({ provider: 'local-openai', model: 'fake-small', cwd: 'C:\\x' }, backend, store, c.emit)
    s.start()
    s.send({ text: 'Вопрос' })
    await c.until(() => c.turns() === 1)
    assert.equal(textOf(c.events), 'Ответ локальной модели')
    const th = c.events.find((e) => e.type === 'thinking.final') as Extract<AgentEvent, { type: 'thinking.final' }>
    assert.equal(th.text, 'поле reasoningразмышляю')
    const body = llm.bodies[0] as { model: string; max_tokens?: number; stream: boolean; messages: { role: string }[] }
    assert.equal(body.model, 'fake-small')
    assert.ok(body.max_tokens, 'локальным — max_tokens')
    assert.equal(body.messages[0]!.role, 'system')
    const usage = c.events.find((e) => e.type === 'usage.updated') as Extract<AgentEvent, { type: 'usage.updated' }>
    assert.deepEqual(usage.usage, { input: 40, output: 7, cacheRead: 10, cacheWrite: 0 })

    // Stop посреди потока: ход прерван, частичный ответ сохранён, следующий запрос из очереди отменён
    llm.replies.push({ text: 'очень длинный ответ, который не успеет дойти до конца', chunkDelayMs: 80 })
    s.send({ text: 'Длинный' })
    s.send({ text: 'В очереди' })
    const deltasBefore = c.events.filter((e) => e.type === 'text.delta').length
    await c.until((ev) => llm.bodies.length === 2 && ev.filter((e) => e.type === 'text.delta').length > deltasBefore)
    await s.interrupt()
    await c.until(() => c.turns() === 3)
    const stops = c.events.filter((e): e is Extract<AgentEvent, { type: 'turn.completed' }> => e.type === 'turn.completed').map((e) => e.stop)
    assert.deepEqual(stops.slice(1).sort(), ['interrupted', 'interrupted'])
    assert.equal(llm.bodies.length, 2, 'запрос из очереди не ушёл')

    const models = await checkOpenAiCompatible(`${llm.url}/v1`, undefined, 'Ollama', globalThis.fetch)
    assert.deepEqual(models.models, ['fake-large', 'fake-small'])
  } finally {
    await llm.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('OpenAI API: max_completion_tokens, reasoning_effort, ключ в заголовке, ошибка сети', async () => {
  const llm = await startFakeLlm()
  const dir = mkdtempSync(join(tmpdir(), 'efpat-chat-'))
  try {
    const backend = new OpenAiBackend({ provider: 'openai-api', baseUrl: `${llm.url}/v1`, apiKey: 'sk-proj-test', label: 'OpenAI API', fetch: globalThis.fetch })
    const c = collector()
    const s = new ChatSession({ provider: 'openai-api', model: 'gpt-5', effort: 'xhigh', cwd: 'C:\\x' }, backend, new TranscriptStore(dir), c.emit)
    s.start()
    s.send({ text: 'Привет', images: [{ mediaType: 'image/png', data: 'AAAA' }] })
    await c.until(() => c.turns() === 1)
    const b = llm.bodies[0] as { max_completion_tokens?: number; reasoning_effort?: string; messages: { content: unknown }[] }
    assert.ok(b.max_completion_tokens)
    assert.equal(b.reasoning_effort, 'high')
    assert.equal(llm.headers[0]!.authorization, 'Bearer sk-proj-test')
    assert.ok(Array.isArray(b.messages[1]!.content), 'картинка ушла частью сообщения')

    const dead: ChatBackend = new OpenAiBackend({ provider: 'openai-api', baseUrl: 'http://127.0.0.1:9/v1', label: 'OpenAI API', fetch: globalThis.fetch })
    const c2 = collector()
    const s2 = new ChatSession({ provider: 'openai-api', model: 'gpt-5', cwd: 'C:\\x' }, dead, new TranscriptStore(dir), c2.emit)
    s2.start()
    s2.send({ text: 'x' })
    await c2.until(() => c2.turns() === 1)
    assert.ok(c2.events.some((e) => e.type === 'error' && e.code === 'PROXY_UNREACHABLE'))
  } finally {
    await llm.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('стоимость Anthropic по тарифу модели', () => {
  assert.equal(anthropicCost('claude-opus-5-5', { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 }), 4)
  assert.equal(anthropicCost('claude-unknown', { input: 0, output: 1_000_000, cacheRead: 0, cacheWrite: 0 }), 50, 'неизвестная — по самой дорогой')
  // Haiku 5.5: до 100 тыс. токенов промпта — $0,10 / $0,50, длиннее — $0,50 / $2,50 (кеш входит в длину промпта)
  assert.equal(anthropicCost('claude-haiku-5-5', { input: 50_000, output: 10_000, cacheRead: 0, cacheWrite: 0 }), 0.01)
  assert.equal(anthropicCost('claude-haiku-5-5', { input: 1_000, output: 10_000, cacheRead: 150_000, cacheWrite: 0 }), 0.033)
})

test('окно истории: при переполнении сдвигается рывком, дальше начало запроса не меняется', async () => {
  const llm = await startFakeLlm()
  const dir = mkdtempSync(join(tmpdir(), 'efpat-chat-'))
  try {
    const backend = new AnthropicBackend({ apiKey: 'sk-ant-test', baseURL: llm.url, fetch: globalThis.fetch })
    const c = collector()
    const s = new ChatSession({ provider: 'anthropic-api', model: 'claude-opus-5-5', cwd: 'C:\\x' }, backend, new TranscriptStore(dir), c.emit)
    s.start()
    const big = (n: number) => `${n}:${'я'.repeat(120_000)}`
    for (let n = 1; n <= 5; n++) {
      llm.replies.push({ text: `ответ ${n}` })
      s.send({ text: big(n) })
      await c.until(() => c.turns() === n)
    }
    type Body = { messages: { role: string; content: string }[] }
    const first = (i: number) => (llm.bodies[i] as Body).messages[0]!.content.slice(0, 2)
    // 4-й ход переполнил окно (480 тыс. > 400 тыс.): начало сдвинулось до 3-го запроса, а не на одну реплику
    assert.equal(first(2), '1:')
    assert.equal(first(3), '3:')
    // 5-й ход — то же начало: прошлый запрос целиком входит в новый, кеш читается
    const prev = (llm.bodies[3] as Body).messages
    const next = (llm.bodies[4] as Body).messages
    assert.equal(first(4), '3:')
    assert.deepEqual(next.slice(0, prev.length), prev)
  } finally {
    await llm.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

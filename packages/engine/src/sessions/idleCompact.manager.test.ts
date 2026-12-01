// Сжатие в простое в SessionManager (idleCompact.ts): после хода на подписке Claude таймер на 54-ю минуту; при
// срабатывании — /compact в этот же чат, если контекст большой и с тех пор ничего не было. Процесс не нужен:
// события подставляются в менеджер, отправка подменяется.
import { mock, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AccountInfo } from '@efpat/shared/accounts'
import type { AgentEnvelope, AgentEvent, UserTurnInput } from '@efpat/shared/agent'
import type { EngineContext } from '../context'
import { SessionManager } from './manager'

async function setup(provider: 'claude-subscription' | 'anthropic-api' = 'claude-subscription', enabled = true) {
  const dir = mkdtempSync(join(tmpdir(), 'efpat-idle-'))
  const ctx: EngineContext = {
    claudeExe: join(dir, 'no-such-claude.exe'),
    proxy: { url: null, noProxy: '' },
    appVersion: 'test',
    fetch: globalThis.fetch.bind(globalThis),
    directFetch: globalThis.fetch.bind(globalThis),
    grokExe: null,
    transcriptsDir: dir,
    claudeConfigDir: dir,
    log: () => undefined,
    trustCheck: async () => true,
    idleCompact: { enabled, minTokens: 200_000, prompt: 'сохрани решения' },
  }
  const sessions = new SessionManager(ctx, {
    get: async (id) => ({ id, provider, label: id, createdAt: 0, hasKey: true }) as AccountInfo,
    secret: async () => 'sk-ant-test',
    home: async () => dir,
    record: async () => undefined,
  })
  const sent: string[] = []
  ;(sessions as unknown as { send: (chatId: string, input: UserTurnInput) => Promise<{ turnId: string }> }).send = async (_c, input) => {
    sent.push(input.text)
    return { turnId: 't' }
  }
  const events: AgentEnvelope[] = []
  sessions.onEnvelope((e) => events.push(e))
  await sessions.open({ chatId: 'c', provider, accountId: 'a', cwd: dir, surface: 'agent' })
  const entry = (sessions as unknown as { entries: Map<string, { session: unknown }> }).entries.get('c')!
  // процесс «жив»: сжатие в простое — только для тёплого процесса (усыплённый не будим)
  entry.session = { busy: false, running: false, close: () => undefined }
  const emit = (event: AgentEvent) => (sessions as unknown as { emit: (e: unknown, ev: AgentEvent) => void }).emit(entry, event)
  const close = () => {
    sessions.closeAll()
    rmSync(dir, { recursive: true, force: true })
  }
  const hibernate = () => (sessions as unknown as { hibernate: (e: unknown, why: string) => void }).hibernate(entry, 'remote')
  return { sessions, sent, events, emit, close, hibernate }
}

const MIN = 60_000
const ctx = (usedTokens: number): AgentEvent => ({ type: 'context.updated', usedTokens, maxTokens: 1_000_000, percent: usedTokens / 10_000 })
const done: AgentEvent = { type: 'turn.completed' } as AgentEvent

test('простой 54 минуты после хода, контекст 250 тыс. — /compact с инструкцией и пометка в ленте', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  const s = await setup()
  try {
    s.emit(ctx(250_000))
    s.emit(done)
    mock.timers.tick(54 * MIN - 1)
    assert.equal(s.sent.length, 0, 'раньше 54-й минуты — нет')
    mock.timers.tick(1)
    await new Promise((r) => setImmediate(r))
    assert.deepEqual(s.sent, ['/compact сохрани решения'])
    assert.ok(s.events.some((e) => e.event.type === 'notice' && /сжимаю контекст/.test(e.event.text)))
  } finally {
    s.close()
    mock.timers.reset()
  }
})

test('маленький контекст, новый запрос, выключено, чат по ключу API — не сжимаем', async () => {
  for (const [name, prepare] of [
    ['контекст 150 тыс.', async () => setup()],
    ['новый запрос после хода', async () => setup()],
    ['выключено в настройках', async () => setup('claude-subscription', false)],
    ['ключ API — кеш пять минут', async () => setup('anthropic-api')],
  ] as const) {
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
    const s = await prepare()
    try {
      s.emit(ctx(name === 'контекст 150 тыс.' ? 150_000 : 250_000))
      s.emit(done)
      if (name === 'новый запрос после хода') s.emit({ type: 'user.message', id: 'u2', text: 'ещё' })
      mock.timers.tick(55 * MIN)
      await new Promise((r) => setImmediate(r))
      assert.deepEqual(s.sent, [], name)
    } finally {
      s.close()
      mock.timers.reset()
    }
  }
})

test('лимит на исходе (allowed_warning) — не сжимаем', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  const s = await setup()
  try {
    s.emit(ctx(250_000))
    s.emit({ type: 'limits.updated', snapshot: { source: 'stream', status: 'allowed_warning', fetchedAt: 0 } })
    s.emit(done)
    mock.timers.tick(55 * MIN)
    await new Promise((r) => setImmediate(r))
    assert.deepEqual(s.sent, [])
  } finally {
    s.close()
    mock.timers.reset()
  }
})

test('усыплённый чат (Remote Control, обрыв VPN) сжатием в простое не будим', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 })
  const s = await setup()
  try {
    s.emit(ctx(250_000))
    s.emit(done)
    s.hibernate()
    mock.timers.tick(55 * MIN)
    await new Promise((r) => setImmediate(r))
    assert.deepEqual(s.sent, [])
  } finally {
    s.close()
    mock.timers.reset()
  }
})

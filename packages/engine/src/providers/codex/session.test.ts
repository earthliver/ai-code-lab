import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentEvent } from '@efpat/shared/agent'
import type { EngineContext } from '../../context'
import { CodexMapper, codexLimits, codexPolicy, displayCommand } from './mapper'
import { CodexSession } from './session'
import { TranscriptStore } from '../../transcripts/store'

const FAKE = join(import.meta.dirname, '..', '..', 'testing', 'fakeCodex.mjs')

function ctx(): EngineContext {
  return {
    claudeExe: 'claude.exe',
    proxy: { url: null, noProxy: '' },
    appVersion: 'test',
    fetch: globalThis.fetch,
    directFetch: globalThis.fetch,
    grokExe: null,
    codexExe: FAKE,
    transcriptsDir: '',
    claudeConfigDir: '',
    log: () => undefined,
  } as EngineContext
}

test('codex mapper: the PowerShell wrapper is taken off the command; a plain command stays', () => {
  assert.deepEqual(displayCommand(`"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -Command 'Get-ChildItem -Name'`), { name: 'PowerShell', command: 'Get-ChildItem -Name' })
  assert.deepEqual(displayCommand(`powershell.exe -NoProfile -Command 'Write-Host ''hi'''`), { name: 'PowerShell', command: "Write-Host 'hi'" })
  // как пишет Codex 0.167: путь с удвоенными слэшами, без -NoProfile, тело в двойных кавычках и в несколько строк
  assert.deepEqual(displayCommand(`"C:\\\\Windows\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe" -Command "Set-Content hello.txt hi\nGet-Content hello.txt"`), {
    name: 'PowerShell',
    command: 'Set-Content hello.txt hi\nGet-Content hello.txt',
  })
  assert.deepEqual(displayCommand('pwsh -NoLogo -c Get-Date'), { name: 'PowerShell', command: 'Get-Date' })
  // macOS и Linux: обёртка login-оболочки
  assert.deepEqual(displayCommand(`/bin/zsh -lc 'ls -la'`), { name: 'Bash', command: 'ls -la' })
  assert.deepEqual(displayCommand(`bash -lc "echo \\"hi\\" \\$HOME"`), { name: 'Bash', command: 'echo "hi" $HOME' })
  assert.deepEqual(displayCommand(`/bin/zsh -lc 'echo '\\''q'\\'''`), { name: 'Bash', command: "echo 'q'" })
  assert.deepEqual(displayCommand('git status'), { name: 'Bash', command: 'git status' })
  assert.deepEqual(displayCommand('powershell.exe -File build.ps1'), { name: 'PowerShell', command: '-File build.ps1' })
  assert.deepEqual(displayCommand('git status'), { name: 'Bash', command: 'git status' })
  assert.deepEqual(displayCommand('powershellish --help'), { name: 'Bash', command: 'powershellish --help' })
})

test('codex mapper: modes → sandbox and approvals; limits → five hours and a week', () => {
  assert.equal(codexPolicy('default', 'C:\\w').sandbox, 'read-only')
  assert.equal(codexPolicy('plan', 'C:\\w').sandbox, 'read-only')
  assert.deepEqual(codexPolicy('acceptEdits', 'C:\\w').sandboxPolicy, { type: 'workspaceWrite', writableRoots: ['C:\\w'], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false })
  assert.equal(codexPolicy('auto', 'C:\\w').approvalsReviewer, 'auto_review')
  assert.equal(codexPolicy('bypassPermissions', 'C:\\w').approvalPolicy, 'never')
  assert.deepEqual(codexLimits({ primary: { usedPercent: 12, resetsAt: 100 }, secondary: { usedPercent: 3 } }, 5), {
    source: 'codex',
    fiveHour: { utilization: 0.12, resetsAt: 100_000 },
    sevenDay: { utilization: 0.03 },
    fetchedAt: 5,
  })
})

test('codex mapper: command output, a file change per card, plan and token usage', () => {
  const m = new CodexMapper()
  const cmd = { type: 'commandExecution', id: 'c1', command: 'git status', cwd: 'C:\\w', status: 'inProgress' }
  assert.deepEqual(
    m.map('item/started', { item: cmd }).map((e) => e.type),
    ['tool.started', 'tool.input'],
  )
  m.map('item/commandExecution/outputDelta', { itemId: 'c1', delta: 'clean\n' })
  assert.deepEqual(m.map('item/completed', { item: { ...cmd, status: 'completed', exitCode: 0, aggregatedOutput: null } }), [{ type: 'tool.result', toolUseId: 'c1', ok: true, text: 'clean\n' }])
  const fc = { type: 'fileChange', id: 'f1', status: 'completed', changes: [{ path: 'C:\\w\\a.txt', kind: { type: 'update', move_path: null }, diff: '@@ -1 +1 @@\n-a\n+b\n' }, { path: 'C:\\w\\b.txt', kind: { type: 'add' }, diff: '+new\n' }] }
  const done = m.map('item/completed', { item: fc })
  assert.deepEqual(done.filter((e) => e.type === 'tool.result').map((e) => (e as { toolUseId: string }).toolUseId), ['f1#0', 'f1#1'])
  assert.deepEqual(m.map('turn/plan/updated', { plan: [{ step: 'read', status: 'completed' }, { step: 'edit', status: 'inProgress' }] }), [
    { type: 'todos.updated', items: [{ content: 'read', status: 'completed' }, { content: 'edit', status: 'in_progress' }] },
  ])
  const usage = m.map('thread/tokenUsage/updated', { tokenUsage: { total: { inputTokens: 1000, cachedInputTokens: 800, outputTokens: 200 }, last: { totalTokens: 27200 }, modelContextWindow: 272000 } })
  assert.deepEqual(usage[0], { type: 'usage.updated', usage: { input: 200, output: 200, cacheRead: 800, cacheWrite: 0 } })
  assert.deepEqual(usage[1], { type: 'context.updated', usedTokens: 27200, maxTokens: 272000, percent: 10 })
  assert.deepEqual(m.map('error', { error: { message: 'stream disconnected' }, willRetry: true })[0]?.type, 'notice', 'повтор Codex — не ошибка хода')
})

/** Сессия на подделке app-server: события копятся, ожидание — по предикату. */
function harness(opts: { resume?: string; mode?: 'default' | 'acceptEdits' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'efpat-codex-'))
  const log = join(dir, 'fake.log')
  process.env.FAKE_CODEX = JSON.stringify({ log })
  const events: AgentEvent[] = []
  const waiters: (() => void)[] = []
  const store = new TranscriptStore(join(dir, 'transcripts'))
  const transcript = { store, accountId: 'codex-1', accountLabel: 'Codex' }
  const s = new CodexSession({ cwd: dir, model: 'gpt-6.2-sol', effort: 'high', mode: opts.mode, resume: opts.resume, transcript }, ctx(), (e) => {
    events.push(e)
    for (const w of waiters.splice(0)) w()
  })
  const until = (pred: () => boolean, ms = 10_000) =>
    new Promise<void>((ok, bad) => {
      const end = Date.now() + ms
      const check = () => {
        if (pred()) return ok()
        if (Date.now() > end) return bad(new Error(`не дождались; события: ${events.map((e) => e.type).join(', ')}`))
        waiters.push(check)
        setTimeout(check, 100)
      }
      check()
    })
  const sent = () => readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { method?: string; params?: Record<string, unknown> })
  // убитый процесс ещё держит папку (cwd) — удаляем с повторами, ошибка уборки не подменяет ошибку теста
  const cleanup = async () => {
    s.close()
    for (let i = 0; i < 20; i++) {
      try {
        rmSync(dir, { recursive: true, force: true })
        return
      } catch {
        await new Promise((r) => setTimeout(r, 250))
      }
    }
  }
  return { s, events, until, sent, cleanup, store }
}

const count = (events: AgentEvent[], type: AgentEvent['type']) => events.filter((e) => e.type === type).length

test('codex session: a turn — start, thinking, streamed answer, usage, limits, done', async () => {
  const h = harness()
  try {
    h.s.start()
    await h.until(() => count(h.events, 'session.started') === 1)
    const started = h.events.find((e) => e.type === 'session.started') as Extract<AgentEvent, { type: 'session.started' }>
    assert.match(started.nativeId, /^thread-/)
    h.s.send({ text: 'hello' })
    await h.until(() => count(h.events, 'turn.completed') === 1)
    const final = h.events.find((e) => e.type === 'text.final') as Extract<AgentEvent, { type: 'text.final' }>
    assert.equal(final.text, 'echo: hello')
    assert.ok(count(h.events, 'text.delta') > 1, 'ответ идёт потоком')
    assert.ok(h.events.some((e) => e.type === 'thinking.final'))
    assert.ok(h.events.some((e) => e.type === 'limits.updated'))
    assert.equal((h.events.find((e) => e.type === 'turn.completed') as { stop: string }).stop, 'end_turn')
    const turn = h.sent().find((m) => m.method === 'turn/start')!
    assert.equal(turn.params?.model, 'gpt-6.2-sol')
    assert.equal(turn.params?.effort, 'high')
    assert.deepEqual(turn.params?.sandboxPolicy, { type: 'readOnly', networkAccess: false }, 'режим «Спрашивать» — только чтение')
    // журнал приложения: id — разговор Codex, запрос и ответ — для поиска в «Чатах» и «Продолжить»
    const saved = h.store.load(started.nativeId, 'codex-chatgpt')!
    assert.equal(saved.meta?.provider, 'codex-chatgpt')
    assert.equal(saved.meta?.accountId, 'codex-1')
    assert.deepEqual(
      saved.lines.map((l) => (l.t === 'user' || l.t === 'assistant' ? [l.t, l.text] : [l.t])),
      [
        ['user', 'hello'],
        ['assistant', 'echo: hello'],
      ],
    )
  } finally {
    await h.cleanup()
  }
})

test('codex session: a command approval becomes a permission card; «Allow» lets it run, the mode changes the sandbox next turn', async () => {
  const h = harness()
  try {
    h.s.send({ text: 'approve please' })
    await h.until(() => count(h.events, 'interaction.requested') === 1)
    const req = (h.events.find((e) => e.type === 'interaction.requested') as Extract<AgentEvent, { type: 'interaction.requested' }>).request
    assert.equal(req.kind, 'permission')
    assert.equal(req.kind === 'permission' && req.toolName, 'PowerShell')
    assert.deepEqual(req.kind === 'permission' && req.input, { command: 'Set-Content hello.txt hi', cwd: (h.sent().find((m) => m.method === 'thread/start')!.params as { cwd: string }).cwd })
    h.s.respond(req.requestId, { kind: 'permission', decision: 'once' })
    await h.until(() => count(h.events, 'turn.completed') === 1)
    const result = h.events.find((e) => e.type === 'tool.result') as Extract<AgentEvent, { type: 'tool.result' }>
    assert.equal(result.ok, true)
    assert.equal((h.events.findLast((e) => e.type === 'text.final') as { text: string }).text, 'echo: file created')
    const reply = h.sent().find((m) => m.method === undefined && (m as { result?: { decision?: string } }).result?.decision)
    assert.deepEqual((reply as { result: unknown }).result, { decision: 'accept' })
    await h.s.setMode('acceptEdits')
    h.s.send({ text: 'next' })
    await h.until(() => count(h.events, 'turn.completed') === 2)
    const second = h.sent().filter((m) => m.method === 'turn/start')[1]!
    assert.equal((second.params?.sandboxPolicy as { type: string }).type, 'workspaceWrite')
  } finally {
    await h.cleanup()
  }
})

test('codex session: stop interrupts the turn and drops the queue; resume continues the same thread', async () => {
  const h = harness()
  let thread = ''
  try {
    h.s.send({ text: 'slow' })
    await h.until(() => count(h.events, 'text.delta') > 3)
    h.s.send({ text: 'after' })
    assert.equal((h.events.findLast((e) => e.type === 'user.message') as { queued?: boolean }).queued, true)
    await h.s.interrupt()
    await h.until(() => count(h.events, 'turn.completed') === 1)
    assert.equal((h.events.find((e) => e.type === 'turn.completed') as { stop: string }).stop, 'interrupted')
    // остановка снимает и очередь: «after» не отправляется
    await new Promise((r) => setTimeout(r, 300))
    assert.equal(h.sent().filter((m) => m.method === 'turn/start').length, 1)
    thread = (h.events.find((e) => e.type === 'session.started') as { nativeId: string }).nativeId
  } finally {
    await h.cleanup()
  }
  const r = harness({ resume: thread })
  try {
    r.s.send({ text: 'again' })
    await r.until(() => count(r.events, 'turn.completed') === 1)
    const resume = r.sent().find((m) => m.method === 'thread/resume')
    assert.equal(resume?.params?.threadId, thread)
  } finally {
    await r.cleanup()
  }
})

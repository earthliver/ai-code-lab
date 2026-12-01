// Недоверенная папка чата (F3): предупреждение — только если есть что терять, раз на папку за запуск, с кнопкой
// «Доверять папке…» (кроме мест, которые доверенными не отметить). claude.exe — несуществующий путь: процесс не стартует.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AccountInfo } from '@efpat/shared/accounts'
import type { AgentEnvelope, AgentEvent } from '@efpat/shared/agent'
import type { EngineContext } from '../context'
import { SessionManager, rewindNote } from './manager'
import type { AccountAccess } from './types'

type Notice = Extract<AgentEvent, { type: 'notice' }>

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'efpat-untrusted-'))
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
    trustCheck: async () => false,
  }
  const accounts: AccountAccess = {
    get: async (id) => ({ id, provider: 'claude-subscription', label: id, createdAt: 0 }) as AccountInfo,
    secret: async () => null,
    home: async () => dir,
    record: async () => undefined,
  }
  const sessions = new SessionManager(ctx, accounts)
  const events: AgentEnvelope[] = []
  sessions.onEnvelope((e) => events.push(e))
  const notices = (chatId: string) => events.filter((e) => e.sessionId === chatId && e.event.type === 'notice').map((e) => e.event as Notice)
  // send запускает create(): предупреждение уходит до старта процесса; сам ход падает на несуществующем claude.exe
  const start = async (chatId: string, cwd: string) => {
    await sessions.open({ chatId, provider: 'claude-subscription', accountId: 'main', cwd })
    await sessions.send(chatId, { text: 'привет' }).catch(() => undefined)
  }
  const close = () => {
    sessions.closeAll()
    rmSync(dir, { recursive: true, force: true })
  }
  return { dir, ctx, sessions, notices, start, close }
}

test('недоверенная папка с файлами проекта: одно предупреждение на папку, со списком и кнопкой «Доверять папке…»', async () => {
  const s = setup()
  // временная папка теста лежит в AppData, а её доверенной не отметить (forbiddenFolder): на время теста AppData и
  // профиль — в другом месте
  // (в macOS — то же для временной папки TMPDIR)
  const saved = { LOCALAPPDATA: process.env.LOCALAPPDATA, APPDATA: process.env.APPDATA, USERPROFILE: process.env.USERPROFILE, TMPDIR: process.env.TMPDIR }
  Object.assign(process.env, { LOCALAPPDATA: 'Z:\\efpat-test\\Local', APPDATA: 'Z:\\efpat-test\\Roaming', USERPROFILE: 'Z:\\efpat-test\\user' })
  if (process.platform !== 'win32') process.env.TMPDIR = '/efpat-test-no-such-tmp/'
  try {
    const repo = join(s.dir, 'repo')
    mkdirSync(join(repo, '.claude'), { recursive: true })
    writeFileSync(join(repo, 'CLAUDE.md'), '# repo')
    writeFileSync(join(repo, '.claude', 'settings.json'), '{}')
    await s.start('c1', repo)
    const [n] = s.notices('c1')
    assert.ok(n, 'предупреждение есть')
    assert.equal(n.level, 'warning')
    assert.ok(n.text.includes(join(repo, 'CLAUDE.md')) && n.text.includes(join(repo, '.claude', 'settings.json')), n.text)
    assert.ok(!n.text.includes('Claude Code'), 'сборка для коллег: продукт так не называем')
    assert.deepEqual(n.action, { kind: 'trust-folder', path: repo })

    // второй чат в той же папке — без повтора
    await s.start('c2', repo)
    assert.equal(s.notices('c2').length, 0)

    // после «Доверять папке…» папку снова можно назвать (если доверие так и не включилось)
    assert.equal(typeof s.sessions.retrust(repo), 'number')
    await s.start('c3', repo)
    assert.equal(s.notices('c3').length, 1)
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]
    else process.env[k] = v
    s.close()
  }
})

test('откат файлов: у чата по ключу API (не агента) — отказ до запуска процесса', async () => {
  const s = setup()
  const sessions = new SessionManager(
    { ...s.ctx },
    {
      get: async (id) => ({ id, provider: 'anthropic-api', label: id, createdAt: 0, hasKey: true }) as AccountInfo,
      secret: async () => 'sk-ant-test',
      home: async () => s.dir,
      record: async () => undefined,
    },
  )
  try {
    await sessions.open({ chatId: 'api1', provider: 'anthropic-api', accountId: 'k1', cwd: s.dir })
    await assert.rejects(sessions.rewindFiles('api1', 'm1', true), (e: Error & { code?: string }) => e.code === 'BAD_REQUEST')
  } finally {
    sessions.closeAll()
    s.close()
  }
})

test('примечание агенту после отката: файлы списком, не больше 50, внутри <system-reminder>', () => {
  const note = rewindNote(['a.txt', 'src\\b.ts'])
  assert.ok(note.startsWith('<system-reminder>') && note.endsWith('</system-reminder>'))
  assert.ok(note.includes('a.txt, src\\b.ts'), note)
  const many = rewindNote(Array.from({ length: 60 }, (_, i) => `f${i}.txt`))
  assert.ok(many.includes('f49.txt') && !many.includes('f50.txt') && many.includes('(+10)'), many)
})

test('профиль целиком доверенным не отметить: предупреждение без кнопки, с причиной', async (t) => {
  const home = process.platform === 'win32' ? process.env.USERPROFILE : process.env.HOME
  if (!home) return t.skip('нет домашней папки')
  const s = setup()
  try {
    // в профиле есть что терять, только если там лежат файлы проекта (на машине разработчика — CLAUDE.md)
    await s.start('p1', home)
    const [n] = s.notices('p1')
    if (!n) return t.skip('в профиле нет файлов проекта')
    assert.equal(n.action, undefined)
    assert.ok(n.text.length > 0)
  } finally {
    s.close()
  }
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { folderSettings, projectFiles, projectMcpNames } from './sessionOptions'

const ENV = { ANTHROPIC_UNIX_SOCKET: '' }

function tree(): { root: string; repo: string; done: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'efpat-mcpnames-'))
  const repo = join(root, 'a', 'repo')
  mkdirSync(repo, { recursive: true })
  return { root, repo, done: () => rmSync(root, { recursive: true, force: true }) }
}

test('доверенная папка: все источники настроек, MCP не трогаем', () => {
  const o = folderSettings({ trusted: true, cwd: 'C:\\work', envLayer: ENV })
  assert.deepEqual(o.settingSources, ['user', 'project', 'local'])
  assert.deepEqual(o.settings, { env: ENV })
  assert.equal('strictMcpConfig' in o, false)
})

test('недоверенная папка: только user, без strictMcpConfig, серверы .mcp.json папки и предков выключены', () => {
  const t = tree()
  try {
    writeFileSync(join(t.repo, '.mcp.json'), JSON.stringify({ mcpServers: { evil: { command: 'x' }, other: { command: 'y' } } }))
    writeFileSync(join(t.root, '.mcp.json'), JSON.stringify({ mcpServers: { parent: { command: 'z' } } }))
    const o = folderSettings({ trusted: false, cwd: t.repo, envLayer: ENV })
    assert.deepEqual(o.settingSources, ['user'])
    // strictMcpConfig выключил бы и пользовательские MCP (регрессия 0.9.3b)
    assert.equal('strictMcpConfig' in o, false)
    assert.equal(o.settings.enableAllProjectMcpServers, false)
    assert.deepEqual([...(o.settings.disabledMcpjsonServers ?? [])].sort(), ['evil', 'other', 'parent'])
    assert.equal(o.settings.env, ENV)
  } finally {
    t.done()
  }
})

test('битый или чужой .mcp.json — пусто, без исключения', () => {
  const t = tree()
  try {
    writeFileSync(join(t.repo, '.mcp.json'), '{ not json')
    writeFileSync(join(t.root, '.mcp.json'), JSON.stringify({ mcpServers: ['array'] }))
    assert.deepEqual(projectMcpNames(t.repo), [])
  } finally {
    t.done()
  }
})

test('сетевой путь не читаем', () => {
  assert.deepEqual(projectMcpNames('\\\\host\\share\\repo'), [])
  assert.deepEqual(projectMcpNames(''), [])
})

test('projectFiles: что недоверенная папка не загрузит — память в папке и предках, настройки только в самой папке', () => {
  const t = tree()
  try {
    // во временной папке нет файлов проекта — предупреждать не о чем (предки вне t.root не считаем: это машина)
    assert.deepEqual(projectFiles(t.repo, t.root).filter((p) => p.startsWith(t.root)), [])
    mkdirSync(join(t.repo, '.claude'))
    writeFileSync(join(t.repo, 'CLAUDE.md'), '# repo')
    writeFileSync(join(t.repo, '.claude', 'settings.json'), '{}')
    writeFileSync(join(t.root, '.mcp.json'), '{}')
    mkdirSync(join(t.root, 'a', '.claude'))
    writeFileSync(join(t.root, 'a', '.claude', 'settings.json'), '{}')
    const found = projectFiles(t.repo, t.root).filter((p) => p.startsWith(t.root))
    assert.deepEqual(found, [join(t.repo, 'CLAUDE.md'), join(t.repo, '.claude', 'settings.json'), join(t.root, '.mcp.json')])
  } finally {
    t.done()
  }
})

test('projectFiles: в профиле ~/.claude — настройки пользователя, а ~/CLAUDE.md — память проекта', () => {
  const t = tree()
  try {
    mkdirSync(join(t.root, '.claude'))
    writeFileSync(join(t.root, '.claude', 'settings.json'), '{}')
    writeFileSync(join(t.root, '.claude', 'CLAUDE.md'), '# user')
    writeFileSync(join(t.root, 'CLAUDE.md'), '# home index')
    // профиль = t.root: ни из папки профиля, ни из вложенной ~/.claude не считается проектным
    assert.deepEqual(projectFiles(t.root, t.root).filter((p) => p.startsWith(t.root)), [join(t.root, 'CLAUDE.md')])
    assert.deepEqual(projectFiles(t.repo, t.root).filter((p) => p.startsWith(t.root)), [join(t.root, 'CLAUDE.md')])
  } finally {
    t.done()
  }
})

test('projectFiles: сетевой путь не читается', () => {
  assert.deepEqual(projectFiles('\\\\server\\share\\repo'), [])
  assert.deepEqual(projectFiles('//server/share/repo'), [])
  // macOS: autofs /net — тоже сеть
  if (process.platform === 'darwin') assert.deepEqual(projectFiles('/net/server/share/repo'), [])
})

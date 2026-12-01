import { test } from 'node:test'
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join, parse } from 'node:path'
import type { PermissionUpdate } from '@anthropic-ai/claude-agent-sdk'
import { describeUpdates, isBroadUpdate } from './permissionRules'

const allow = (toolName: string, ruleContent?: string): PermissionUpdate => ({
  type: 'addRules',
  rules: [{ toolName, ruleContent }],
  behavior: 'allow',
  destination: 'localSettings',
})

test('F7: широкие правила «Всегда» распознаются', () => {
  assert.equal(isBroadUpdate(allow('Bash')), true)
  assert.equal(isBroadUpdate(allow('Bash', '*')), true)
  assert.equal(isBroadUpdate(allow('Bash', ':*')), true)
  assert.equal(isBroadUpdate(allow('Edit', '//**')), true)
  assert.equal(isBroadUpdate(allow('Read', '~/**')), true)
  assert.equal(isBroadUpdate(allow('mcp__jira')), true)
  // подчёркивание в имени сервера (ревью Codex): тоже весь сервер
  assert.equal(isBroadUpdate(allow('mcp__corp_jira')), true)
  assert.equal(isBroadUpdate(allow('mcp__corp_jira__*')), true)
  // корень диска своей ОС: C:\ в Windows, / в macOS
  assert.equal(isBroadUpdate({ type: 'addDirectories', directories: [parse(homedir()).root], destination: 'localSettings' }), true)
  assert.equal(isBroadUpdate({ type: 'addDirectories', directories: [homedir()], destination: 'localSettings' }), true)
  assert.equal(isBroadUpdate({ type: 'setMode', mode: 'bypassPermissions', destination: 'localSettings' }), true)
})

test('F7 в macOS: корень тома /Volumes — широкое правило', { skip: process.platform !== 'darwin' }, () => {
  assert.equal(isBroadUpdate({ type: 'addDirectories', directories: ['/Volumes/Backup'], destination: 'localSettings' }), true)
  assert.equal(isBroadUpdate({ type: 'addDirectories', directories: ['/Volumes/Backup/proj'], destination: 'localSettings' }), false)
})

test('F7: узкие правила проходят', () => {
  assert.equal(isBroadUpdate(allow('Bash', 'npm test:*')), false)
  assert.equal(isBroadUpdate(allow('Edit', '/src/**')), false)
  assert.equal(isBroadUpdate(allow('mcp__jira__get_issue')), false)
  assert.equal(isBroadUpdate(allow('mcp__corp_jira__get_issue')), false)
  assert.equal(isBroadUpdate({ ...allow('Bash'), behavior: 'deny' } as PermissionUpdate), false)
  assert.equal(isBroadUpdate({ type: 'addDirectories', directories: [join(homedir(), 'work', 'proj')], destination: 'localSettings' }), false)
  assert.equal(isBroadUpdate({ type: 'setMode', mode: 'acceptEdits', destination: 'session' }), false)
})

test('F7: «Всегда» показывает каждое правило и место записи', () => {
  const d = describeUpdates([
    { type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm test:*' }, { toolName: 'Read' }], behavior: 'allow', destination: 'localSettings' },
    { type: 'addDirectories', directories: ['C:\\work'], destination: 'session' },
  ])
  assert.equal(d.length, 3)
  assert.deepEqual(d[0], { text: 'Bash(npm test:*)', destination: 'localSettings' })
  assert.equal(d[1]!.text, 'Read')
  assert.equal(d[2]!.destination, 'session')
  assert.match(d[2]!.text, /C:\\work/)
})

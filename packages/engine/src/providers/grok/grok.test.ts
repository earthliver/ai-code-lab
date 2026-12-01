import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkGrokInit, checkInspectReport, grokConfigToml, grokEnv, grokIdentity, parseGrokLine, replayPrompt } from './protocol'

const init = (tools: string[], extra: Record<string, unknown> = {}) =>
  JSON.stringify({ type: 'system', subtype: 'init', session_id: 's', model: 'grok-4.7', tools, mcp_servers: [], skills: [], ...extra })

test('поток Grok: init, дельты текста и мышления, инструмент, хук, итог', () => {
  const i = parseGrokLine(init(['search_tool', 'use_tool']))
  assert.equal(i.kind, 'init')
  assert.deepEqual(checkGrokInit(i as Extract<typeof i, { kind: 'init' }>), [])
  assert.deepEqual(parseGrokLine(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hi' } } })), { kind: 'text', text: 'Hi' })
  assert.deepEqual(parseGrokLine(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'hm' } } })), { kind: 'thinking', text: 'hm' })
  const tool = parseGrokLine(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't', name: 'run_terminal_command', input: { cmd: 'dir' } }] } }))
  assert.equal(tool.kind, 'tool')
  assert.equal(parseGrokLine(JSON.stringify({ type: 'system', subtype: 'hook_started', hook_name: 'SessionStart' })).kind, 'hook')
  const r = parseGrokLine(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Done', usage: { input_tokens: 800, output_tokens: 20 } }))
  assert.equal(r.kind, 'result')
  assert.equal((r as { ok: boolean }).ok, true)
  assert.equal(parseGrokLine('не json').kind, 'ignore')
})

test('init с инструментами, MCP или скилами — нарушение', () => {
  const bad = parseGrokLine(init(['run_terminal_command', 'read_file', 'search_tool', 'use_tool'], { mcp_servers: [{ name: 'exchange-mail', status: 'connected' }], skills: ['code-review'] }))
  const p = checkGrokInit(bad as Extract<typeof bad, { kind: 'init' }>).join('; ')
  assert.match(p, /лишние инструменты: run_terminal_command, read_file/)
  assert.match(p, /MCP-серверы: exchange-mail/)
  assert.match(p, /скилы: code-review/)
})

test('grok inspect: только наши файлы и закреплённый запрет хуков', () => {
  const ours = ['C:/h/config.toml', 'C:/h/requirements.toml']
  const clean = {
    configSources: { layers: [{ path: 'C:/h/config.toml' }, { path: 'C:/h/requirements.toml' }] },
    permissions: { enforced: [{ setting: 'nonManagedHooks', enabled: false, source: 'C:/h/requirements.toml' }] },
    hooks: [{ event: 'SessionStart', source: { type: 'claude' } }],
  }
  assert.deepEqual(checkInspectReport(clean, ours), [])
  const dirty = { ...clean, mcpServers: [{ name: 'jira' }], projectInstructions: ['CLAUDE.md'], permissions: { enforced: [] } }
  const p = checkInspectReport(dirty, ours).join('; ')
  assert.match(p, /MCP-серверы: jira/)
  assert.match(p, /инструкции проекта/)
  assert.match(p, /allow_managed_hooks_only/)
})

test('конфиг Grok: без MCP-серверов, совместимость выключена; окружение без чужих GROK_*', () => {
  const toml = grokConfigToml('C:\\h')
  assert.ok(!/mcp_servers/.test(toml))
  assert.match(toml, /\[compat\.claude\][\s\S]*hooks = false/)
  assert.match(toml, /session_search = false/)
  const env = grokEnv({ PATH: 'x', GROK_AUTH_PATH: 'C:/Users/u/.grok/auth.json', GROK_HOME: 'C:/Users/u/.grok' }, 'C:/iso')
  assert.equal(env.GROK_HOME, 'C:/iso')
  assert.equal(env.GROK_AUTH_PATH, undefined, 'путь к настоящему входу не доходит до grok')
  assert.equal(env.GROK_TELEMETRY_ENABLED, 'false')
})

test('почта из входа Grok', () => {
  const jwt = (claims: object) => `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`
  assert.equal(grokIdentity(JSON.stringify({ tokens: { access: jwt({ email: 'K.L@example.com' }) } }))?.email, 'k.l@example.com')
  assert.equal(grokIdentity('не json'), null)
})

test('история разговора одним сообщением для Grok', () => {
  assert.equal(replayPrompt([{ role: 'user', text: 'Один' }]), 'Один')
  const p = replayPrompt([
    { role: 'user', text: 'Первый' },
    { role: 'assistant', text: 'Ответ' },
    { role: 'user', text: 'Второй' },
  ])
  assert.match(p, /<conversation>[\s\S]*Пользователь:\nПервый[\s\S]*Ассистент:\nОтвет[\s\S]*<\/conversation>/)
  assert.ok(p.endsWith('Второй'))
})

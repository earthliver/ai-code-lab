import { test } from 'node:test'
import assert from 'node:assert/strict'
import { KIMI_DEFAULT_ENDPOINT, PROVIDERS, PROVIDER_ORDER, isClaudeCodeAgent, isLocalEndpoint, kimiEndpointOf, accountUsable, apiKeyProblem, capsOf, modelOptionsOf, normalizeLocalEndpoint, type AccountInfo } from './accounts'
import { redactSecrets } from './redact'

test('каталог: все провайдеры одной сборкой; Grok — чат без инструментов и файлов', () => {
  assert.deepEqual(PROVIDER_ORDER, ['claude-subscription', 'anthropic-api', 'codex-chatgpt', 'openai-api', 'grok-subscription', 'kimi-code', 'local-openai'])
  const grok = PROVIDERS['grok-subscription']
  assert.equal(grok.caps.tools, false)
  assert.equal(grok.caps.fileAccess, 'none')
  assert.equal(capsOf({ provider: 'anthropic-api' }, 'agent').tools, true, 'агент на ключе — с инструментами')
  assert.equal(capsOf({ provider: 'anthropic-api' }).tools, false)
})

test('Kimi Code: агент Claude Code, адрес — только известный', () => {
  assert.equal(PROVIDERS['kimi-code'].auth, 'api-key')
  assert.equal(PROVIDERS['kimi-code'].caps.tools, true)
  assert.ok(isClaudeCodeAgent('kimi-code'))
  assert.ok(isClaudeCodeAgent('claude-subscription'))
  assert.ok(isClaudeCodeAgent('anthropic-api', 'agent'))
  assert.ok(!isClaudeCodeAgent('anthropic-api', 'chat'))
  assert.ok(!isClaudeCodeAgent('codex-chatgpt'))
  assert.equal(kimiEndpointOf({}), KIMI_DEFAULT_ENDPOINT)
  assert.equal(kimiEndpointOf({ baseUrl: 'https://api.kimi.com/coding/' }), 'https://api.kimi.com/coding/')
  assert.equal(kimiEndpointOf({ baseUrl: 'https://evil.example/coding/' }), KIMI_DEFAULT_ENDPOINT, 'чужой адрес не принимается')
})

test('адрес OpenAI-совместимого сервиса: любая машина и облако по https, http — только своя машина и частная сеть', () => {
  const ok = (u: string) => {
    const r = normalizeLocalEndpoint(u)
    assert.ok('url' in r, `${u}: ${'error' in r ? r.error : ''}`)
    return (r as { url: string }).url
  }
  const bad = (u: string, re: RegExp) => {
    const r = normalizeLocalEndpoint(u)
    assert.ok('error' in r, u)
    assert.match((r as { error: string }).error, re)
  }
  assert.equal(ok('http://localhost:11434/v1/'), 'http://localhost:11434/v1')
  ok('http://127.0.0.1:1234/v1')
  ok('http://192.168.1.20:8000/v1')
  ok('http://10.0.0.5/v1')
  ok('http://gpu-box:8000/v1')
  assert.equal(ok('https://api.deepseek.com/v1'), 'https://api.deepseek.com/v1')
  ok('https://openrouter.ai/api/v1')
  ok('https://generativelanguage.googleapis.com/v1beta/openai')
  ok('https://dashscope-intl.aliyuncs.com/compatible-mode/v1')
  ok('https://api.x.ai/v1')
  bad('http://example.com/v1', /https/)
  bad('http://user:pw@localhost:1/v1', /логина/)
  bad('https://api.example.com/v1?key=1', /параметров/)
  bad('ftp://localhost/v1', /http/)
  bad('не адрес', /не адрес/)
})

test('сеть OpenAI-совместимого сервиса: своя машина и частная сеть — напрямую, облако — через прокси', () => {
  for (const u of ['http://localhost:11434/v1', 'http://127.0.0.1:1/v1', 'http://192.168.1.20:8000/v1', 'http://gpu-box:8000/v1', 'http://[::1]:8080/v1'])
    assert.equal(isLocalEndpoint(u), true, u)
  for (const u of ['https://api.deepseek.com/v1', 'https://openrouter.ai/api/v1', 'не адрес']) assert.equal(isLocalEndpoint(u), false, u)
})

test('ключи: проверка вида и вычистка из текста', () => {
  assert.equal(apiKeyProblem('sk-ant-api03-abcdefgh'), null)
  assert.match(apiKeyProblem('short')!, /неполным/)
  assert.match(apiKeyProblem('sk-ant abc defgh')!, /пробелов/)
  assert.ok(!redactSecrets('ключ sk-ant-api03-abcdefghijkl и sk-proj-abcdefghijklmnopqrst').includes('abcdefgh'))
})

test('готовность аккаунта к чату и список моделей', () => {
  const base = { createdAt: 0, label: 'x' }
  assert.equal(accountUsable({ ...base, id: 'a', provider: 'anthropic-api' }), 'Не задан ключ API')
  assert.equal(accountUsable({ ...base, id: 'a', provider: 'anthropic-api', hasKey: true }), null)
  assert.equal(accountUsable({ ...base, id: 'g', provider: 'grok-subscription', isolated: true }), 'Нужно войти')
  assert.equal(accountUsable({ ...base, id: 'c', provider: 'claude-subscription', builtin: true }), null)
  assert.equal(accountUsable({ ...base, id: 'c2', provider: 'claude-subscription', isolated: true }), 'Нужно войти')
  // Codex — обычный вход пользователя: годится только после успешной «Проверить»
  assert.match(accountUsable({ ...base, id: 'x', provider: 'codex-chatgpt' })!, /Проверить/)
  assert.match(accountUsable({ ...base, id: 'x', provider: 'codex-chatgpt', signedIn: true, check: { at: 1, ok: false, message: 'plus' } })!, /Проверить/)
  assert.equal(accountUsable({ ...base, id: 'x', provider: 'codex-chatgpt', signedIn: true, check: { at: 1, ok: true, message: 'ok' } }), null)
  const local: AccountInfo = { ...base, id: 'l', provider: 'local-openai', baseUrl: 'http://localhost:1/v1', models: ['qwen-coder', 'llama'] }
  assert.equal(accountUsable(local), null)
  assert.deepEqual(
    modelOptionsOf(local).map((m) => m.value),
    ['qwen-coder', 'llama'],
  )
  const openai: AccountInfo = { ...base, id: 'o', provider: 'openai-api', hasKey: true, models: ['gpt-5', 'whisper-1', 'text-embedding-3-large', 'gpt-5-mini', 'gpt-4o-realtime-preview'] }
  assert.deepEqual(
    modelOptionsOf(openai).map((m) => m.value),
    ['gpt-5', 'gpt-5-mini'],
  )
})

test('провайдеры: один список для типа, каталога и проверок запросов окна', async () => {
  const { PROVIDER_KINDS } = await import('./agent/events')
  const { InvokeSchemas } = await import('./ipc/contract')
  assert.deepEqual([...PROVIDER_KINDS].sort(), Object.keys(PROVIDERS).sort())
  assert.deepEqual([...PROVIDER_ORDER].sort(), Object.keys(PROVIDERS).sort(), 'в «Аккаунтах» видны все (вне сборки для коллег)')
  for (const provider of PROVIDER_KINDS) assert.ok(InvokeSchemas['accounts.add'].safeParse({ provider }).success, provider)
})

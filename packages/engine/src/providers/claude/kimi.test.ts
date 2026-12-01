import { test } from 'node:test'
import assert from 'node:assert/strict'
import { KIMI_CONTEXT, kimiRouteEnv } from './kimi'

test('Kimi Code в Claude Code: адрес, одна модель на все роли, окно 256K, без токена-заменителя', () => {
  const env = kimiRouteEnv('https://api.kimi.ai/coding/', ' k3.1-pro ')
  assert.equal(env.ANTHROPIC_BASE_URL, 'https://api.kimi.ai/coding/')
  for (const k of ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_FABLE_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL'])
    assert.equal(env[k], 'k3.1-pro', k)
  assert.equal(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW, String(KIMI_CONTEXT))
  assert.equal(env.CLAUDE_CODE_MAX_CONTEXT_TOKENS, String(KIMI_CONTEXT))
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, '', 'Bearer-токен пользователя не уходит в Kimi')
  assert.ok(!('ANTHROPIC_API_KEY' in env), 'ключ — только в окружении процесса, не в слое settings')
})

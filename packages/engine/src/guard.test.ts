import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildChildEnv } from './proc/env'
import { neutralRouteEnv } from './guard'
import { errorCode, errorText } from './providers/claude/mapper'
import { httpProblem } from './providers/chat/types'
import { join } from 'node:path'

test('F3: settings.env гасит переключатели провайдера, но не трогает ANTHROPIC_BASE_URL', () => {
  const env = neutralRouteEnv()
  // провайдеры и альтернативные адреса — пусто (безопасный дефолт, перекрывает project/local)
  assert.equal(env.CLAUDE_CODE_USE_BEDROCK, '')
  assert.equal(env.CLAUDE_CODE_USE_VERTEX, '')
  assert.equal(env.ANTHROPIC_UNIX_SOCKET, '')
  assert.equal(env.ANTHROPIC_BEDROCK_BASE_URL, '')
  assert.equal(env.ANTHROPIC_CUSTOM_HEADERS, '')
  // ANTHROPIC_BASE_URL не задаём — пустая строка на основном пути чата рискованна; подмену закрывает гейт доверия
  assert.ok(!('ANTHROPIC_BASE_URL' in env))
})

test('окружение CLI: чужой адрес API и сокет из окружения родителя не доходят до Claude Code', () => {
  const env = buildChildEnv(
    { kind: 'claude-subscription', proxy: { url: null, noProxy: '' } },
    { PATH: 'x', ANTHROPIC_BASE_URL: 'https://elsewhere', ANTHROPIC_UNIX_SOCKET: '/tmp/s', ANTHROPIC_API_KEY: 'k', CLAUDE_CODE_USE_BEDROCK: '1' },
  )
  assert.equal(env.PATH, 'x')
  for (const k of ['ANTHROPIC_BASE_URL', 'ANTHROPIC_UNIX_SOCKET', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_USE_BEDROCK']) assert.ok(!(k in env), k)
})

test('ошибки провайдера: 403 по региону и 401 — вход', () => {
  assert.equal(httpProblem(403, 'OpenAI', 'unsupported_country').code, 'GEO_BLOCKED')
  assert.equal(httpProblem(401, 'Claude API').code, 'AUTH_EXPIRED')
  assert.equal(errorCode('Request not allowed', 403), 'GEO_BLOCKED')
  assert.equal(errorCode('API Error: 401 invalid token', 401), 'AUTH_EXPIRED')
  assert.match(errorText('API Error: 401 invalid token', 401), /Вход в Claude истёк/)
})

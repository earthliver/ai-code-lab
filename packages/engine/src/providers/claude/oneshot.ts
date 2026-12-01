import { query } from '@anthropic-ai/claude-agent-sdk'
import { redactSecrets } from '@efpat/shared'
import { t } from '@efpat/shared/i18n'
import { buildChildEnv } from '../../proc/env'
import { spawnHidden } from '../../proc/spawn'
import type { EngineContext } from '../../context'
import { errorText } from './mapper'

export interface OneShotRequest {
  prompt: string
  system: string
  cwd: string
  model?: string
  effort?: 'low' | 'medium' | 'high'
  timeoutMs?: number
  /** ключ Claude API или Kimi Code; без него — вход Claude Code пользователя */
  apiKey?: string
  /** маршрут к модели не Anthropic (Kimi Code, «Проверить»): слой settings.env и окружение процесса */
  routeEnv?: Record<string, string>
}

/**
 * Разовый запрос к Claude без инструментов и без следов: сессия не пишется в ~/.claude/projects
 * (`persistSession: false`), настройки пользователя не читаются (`settingSources: []` — ни хуков,
 * ни MCP, ни CLAUDE.md), инструментов нет (`tools: []`). Для «✨ сообщения коммита» и подобного.
 */
export async function oneShotText(ctx: EngineContext, o: OneShotRequest): Promise<string> {
  const env = buildChildEnv({ kind: o.apiKey ? 'claude-api' : 'claude-subscription', apiKey: o.apiKey, proxy: ctx.proxy, appVersion: ctx.appVersion })
  if (o.routeEnv) Object.assign(env, o.routeEnv)
  // свой маршрут (Kimi) — в слой settings.env сессии
  const routeEnv = o.routeEnv
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), o.timeoutMs ?? 120_000)
  const q = query({
    prompt: o.prompt,
    options: {
      cwd: o.cwd,
      model: o.model ?? 'sonnet',
      effort: o.effort ?? 'low',
      systemPrompt: o.system,
      tools: [],
      persistSession: false,
      settingSources: [],
      maxTurns: 1,
      abortController: ac,
      env,
      ...(routeEnv ? { settings: { env: routeEnv } } : {}),
      pathToClaudeCodeExecutable: ctx.claudeExe,
      spawnClaudeCodeProcess: (s) => spawnHidden({ ...s, onStderr: (line) => ctx.log('debug', `[claude oneshot] ${redactSecrets(line).trimEnd()}`) }) as never,
    },
  })
  let text = ''
  try {
    for await (const m of q) {
      const msg = m as {
        type: string
        subtype?: string
        result?: string
        message?: { content?: { type: string; text?: string }[] }
        errors?: string[]
      }
      if (msg.type === 'assistant') {
        for (const b of msg.message?.content ?? []) if (b.type === 'text' && b.text) text += b.text
      } else if (msg.type === 'result') {
        if (msg.subtype !== 'success') throw new Error(errorText(msg.errors?.join('; ') || msg.subtype || t('ошибка')))
        if (typeof msg.result === 'string' && msg.result.trim()) text = msg.result
      }
    }
  } catch (e) {
    if (ac.signal.aborted) throw new Error(t('Claude не ответил за отведённое время'))
    throw e
  } finally {
    clearTimeout(timer)
  }
  return text.trim()
}

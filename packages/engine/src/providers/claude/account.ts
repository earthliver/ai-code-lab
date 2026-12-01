import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import { redactSecrets } from '@efpat/shared'
import { t } from '@efpat/shared/i18n'
import type { AccountIdentity } from '@efpat/shared/accounts'
import { buildChildEnv } from '../../proc/env'
import { spawnHidden } from '../../proc/spawn'
import type { EngineContext } from '../../context'

const PLAN: Record<string, string> = { team: 'Team', enterprise: 'Enterprise', max: 'Max', pro: 'Pro', free: 'Free' }

/** Ввод, который никогда ничего не отправляет: процесс только рукопожатие и ответы на служебные запросы. */
async function* silence(signal: AbortSignal): AsyncGenerator<SDKUserMessage> {
  await new Promise<void>((r) => signal.addEventListener('abort', () => r(), { once: true }))
}

/**
 * Кто вошёл в Claude Code (основной вход или изолированная папка доп. аккаунта): рукопожатие
 * Agent SDK без единого сообщения — без настроек пользователя, инструментов и записи сессии.
 */
export async function claudeAccountInfo(
  ctx: EngineContext,
  o: { configDir?: string; apiKey?: string; timeoutMs?: number } = {},
): Promise<{ identity: AccountIdentity; apiKeySource?: string; tokenSource?: string }> {
  const env = buildChildEnv({
    kind: o.apiKey ? 'claude-api' : 'claude-subscription',
    proxy: ctx.proxy,
    apiKey: o.apiKey,
    home: o.configDir,
    appVersion: ctx.appVersion,
  })
  const cwd = join(tmpdir(), 'efpat-account-check')
  mkdirSync(cwd, { recursive: true })
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), o.timeoutMs ?? 60_000)
  const q = query({
    prompt: silence(ac.signal),
    options: {
      cwd,
      tools: [],
      persistSession: false,
      settingSources: [],
      abortController: ac,
      env,
      pathToClaudeCodeExecutable: ctx.claudeExe,
      spawnClaudeCodeProcess: (s) => spawnHidden({ ...s, onStderr: (line) => ctx.log('debug', `[claude account] ${redactSecrets(line).trimEnd()}`) }) as never,
    },
  })
  try {
    const info = await Promise.race([
      q.accountInfo(),
      new Promise<never>((_, rej) => ac.signal.addEventListener('abort', () => rej(new Error(t('Claude Code не ответил за минуту'))), { once: true })),
    ])
    const plan = info.subscriptionType ? (PLAN[info.subscriptionType.toLowerCase()] ?? info.subscriptionType) : undefined
    return {
      identity: { email: info.email, organization: info.organization, plan },
      apiKeySource: info.apiKeySource,
      tokenSource: info.tokenSource,
    }
  } finally {
    clearTimeout(timer)
    ac.abort()
    try {
      q.close()
    } catch {
      // уже закрыт
    }
  }
}

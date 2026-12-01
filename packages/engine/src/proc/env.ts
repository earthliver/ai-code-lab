import { applyProxyEnv, type EffectiveProxy } from '@efpat/shared'
import { t } from '@efpat/shared/i18n'

export type ChildKind = 'claude-subscription' | 'claude-api' | 'codex' | 'grok' | 'git' | 'shell'

export interface ChildEnvOptions {
  kind: ChildKind
  proxy: EffectiveProxy
  /** изолированная домашняя папка аккаунта: CLAUDE_CONFIG_DIR / CODEX_HOME / GROK_HOME */
  home?: string
  /** ключ API для claude-api */
  apiKey?: string
  appVersion?: string
}

/** Переменные, которые не должны доходить до дочерних CLI ни при каких условиях. */
const ALWAYS_STRIP_PREFIXES = ['VSCODE_', 'CLAUDE_CODE_', 'CLAUDE_AGENT_SDK', 'ELECTRON_']
const ALWAYS_STRIP = new Set([
  'CLAUDECODE',
  'CLAUDE_PID',
  'CLAUDE_EFFORT',
  'CLAUDE_CONFIG_DIR',
  'MCP_CONNECTION_NONBLOCKING',
  'NODE_OPTIONS',
  'EFPAT_PROXY_URL',
  'EFPAT_NO_PROXY',
])
/** Переменные, которые перехватывают авторизацию или адрес API Claude Code у подписки. */
const CLAUDE_AUTH_OVERRIDES = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_PROFILE',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_UNIX_SOCKET',
  'CLAUDE_CODE_OAUTH_TOKEN',
]
const OPENAI_AUTH_OVERRIDES = ['OPENAI_API_KEY', 'CODEX_API_KEY', 'OPENAI_BASE_URL']

/**
 * Окружение дочернего процесса (claude / codex / grok / git).
 * Наследует пользовательские переменные (на них опираются MCP-серверы пользователя),
 * но вычищает следы родительских сессий (VS Code, Claude Code), чужую авторизацию
 * и выставляет прокси приложения.
 */
export function buildChildEnv(opts: ChildEnvOptions, base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string | undefined> = { ...base }
  for (const k of Object.keys(env)) {
    if (ALWAYS_STRIP.has(k) || ALWAYS_STRIP_PREFIXES.some((p) => k.startsWith(p))) delete env[k]
  }
  applyProxyEnv(env, opts.proxy)

  switch (opts.kind) {
    case 'claude-subscription':
    case 'claude-api':
      for (const k of CLAUDE_AUTH_OVERRIDES) delete env[k]
      if (opts.kind === 'claude-api') {
        if (!opts.apiKey) throw new Error(t('Не задан ключ API'))
        env.ANTHROPIC_API_KEY = opts.apiKey
      }
      if (opts.home) env.CLAUDE_CONFIG_DIR = opts.home
      env.DISABLE_AUTOUPDATER = '1'
      env.CLAUDE_CODE_ENABLE_TODO_TOOLS = '1'
      env.CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS = '1'
      env.CLAUDE_AGENT_SDK_CLIENT_APP = `ai-code-lab/${opts.appVersion ?? 'dev'}`
      break
    case 'codex':
      for (const k of OPENAI_AUTH_OVERRIDES) delete env[k]
      if (opts.home) env.CODEX_HOME = opts.home
      break
    case 'grok':
      if (opts.home) env.GROK_HOME = opts.home
      break
    case 'git':
      env.GIT_TERMINAL_PROMPT = '0'
      env.LANGUAGE = 'en'
      break
    case 'shell':
      // команда «!»: окружение пользователя без служебного приложения; голое имя — не из рабочей папки (F1)
      for (const k of Object.keys(env)) if (k.startsWith('EFPAT_')) delete env[k]
      env.NoDefaultCurrentDirectoryInExePath = '1'
      break
  }
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(env)) if (v !== undefined) out[k] = v
  return out
}

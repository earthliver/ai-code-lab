/**
 * Аккаунты и провайдеры: подписки (Claude Code, Codex, Grok, Kimi Code), ключи API (Claude, OpenAI) и любые
 * OpenAI-совместимые сервисы — облачные и локальные.
 */
import type { Capabilities, Effort, ProviderKind } from './agent/events'
import { t } from './i18n'

export interface ModelOption {
  value: string
  displayName: string
}

export type AuthKind = 'claude-main' | 'claude-login' | 'api-key' | 'endpoint' | 'grok-login' | 'codex-login'

export interface ProviderSpec {
  kind: ProviderKind
  title: string
  description: string
  auth: AuthKind
  icon: string
  /** чат без инструментов (API, Grok) или агент (Claude Code, Codex) */
  caps: Capabilities
  models: ModelOption[]
  defaultModel: string
  /** уровни усилия, которые провайдер понимает (пусто — выбора нет) */
  efforts: Effort[]
  /** можно добавить ещё один такой аккаунт */
  addable: boolean
  /** не больше одного аккаунта этого провайдера */
  single?: boolean
  /** почему пока недоступен (Codex — до установки CLI) */
  unavailable?: string
}

const CHAT_CAPS: Capabilities = {
  tools: false,
  fileAccess: 'none',
  permissions: false,
  questions: false,
  planMode: false,
  resume: 'replay',
  images: true,
  limits: 'none',
}

export const AGENT_CAPS: Capabilities = {
  tools: true,
  fileAccess: 'workspace',
  permissions: true,
  questions: true,
  planMode: true,
  resume: 'native',
  images: true,
  limits: 'oauth-usage',
}

/** Kimi Code: адреса, совместимые с Anthropic (документация Kimi Code, «Claude Code»), — международный и китайский. */
export const KIMI_ENDPOINTS = ['https://api.kimi.ai/coding/', 'https://api.kimi.com/coding/'] as const
export const KIMI_DEFAULT_ENDPOINT = KIMI_ENDPOINTS[0]

const CLAUDE_MODELS: ModelOption[] = [
  { value: 'opus', displayName: 'Opus' },
  { value: 'sonnet', displayName: 'Sonnet' },
  { value: 'haiku', displayName: 'Haiku' },
  { value: 'fable', displayName: 'Fable' },
]

export const ANTHROPIC_API_MODELS: ModelOption[] = [
  { value: 'claude-opus-5-5', displayName: 'Claude Opus 5.5' },
  { value: 'claude-sonnet-5-5', displayName: 'Claude Sonnet 5.5' },
  { value: 'claude-haiku-5-5', displayName: 'Claude Haiku 5.5' },
  { value: 'claude-fable-5-1', displayName: 'Claude Fable 5.1' },
]

export const PROVIDERS: Record<ProviderKind, ProviderSpec> = {
  'claude-subscription': {
    kind: 'claude-subscription',
    title: t('Claude (подписка)'),
    description: t('Claude Code под вашим входом: CLAUDE.md, скилы, MCP-серверы, инструменты с разрешениями.'),
    auth: 'claude-main',
    icon: 'sparkle',
    caps: AGENT_CAPS,
    models: CLAUDE_MODELS,
    defaultModel: 'opus',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    addable: true,
  },
  'anthropic-api': {
    kind: 'anthropic-api',
    title: t('Claude API (ключ)'),
    description: t('Messages API с вашим ключом: чат без инструментов; по выбору — агент Claude Code на этом ключе.'),
    auth: 'api-key',
    icon: 'key',
    caps: { ...CHAT_CAPS },
    models: ANTHROPIC_API_MODELS,
    defaultModel: 'claude-opus-5-5',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    addable: true,
  },
  'codex-chatgpt': {
    kind: 'codex-chatgpt',
    title: 'ChatGPT (Codex)',
    description: t('Агент Codex под вашим обычным входом Codex (ChatGPT или ключ OpenAI): песочница, подтверждения, лимиты подписки.'),
    auth: 'codex-login',
    icon: 'hubot',
    caps: { ...AGENT_CAPS, questions: false, planMode: false, limits: 'codex' },
    // список моделей приходит из Codex при «Проверить» (model/list); это — запасной на случай, если проверки не было
    models: [
      { value: 'gpt-6.2-sol', displayName: 'GPT-6.2-Sol' },
      { value: 'gpt-6.2-astra', displayName: 'GPT-6.2-Astra' },
    ],
    defaultModel: 'gpt-6.2-sol',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    addable: true,
    single: true,
  },
  'openai-api': {
    kind: 'openai-api',
    title: t('OpenAI API (ключ)'),
    description: t('Chat Completions с вашим ключом: чат без инструментов.'),
    auth: 'api-key',
    icon: 'key',
    caps: { ...CHAT_CAPS },
    models: [
      { value: 'gpt-5', displayName: 'GPT-5' },
      { value: 'gpt-5-mini', displayName: 'GPT-5 mini' },
    ],
    defaultModel: 'gpt-5',
    efforts: ['low', 'medium', 'high'],
    addable: true,
  },
  'grok-subscription': {
    kind: 'grok-subscription',
    title: t('Grok (подписка)'),
    description: t('Чат Grok под вашим входом SuperGrok: без инструментов, файлов и рабочей папки.'),
    auth: 'grok-login',
    icon: 'comment',
    caps: { ...CHAT_CAPS, images: false },
    // имена из models_cache.json Grok Build 1.0.44
    models: [
      { value: 'grok-4.7', displayName: 'Grok 4.7' },
      { value: 'grok-4.7-build-fast', displayName: 'Grok 4.7 Build Fast' },
      { value: 'grok-4.6', displayName: 'Grok 4.6' },
    ],
    defaultModel: 'grok-4.7',
    efforts: ['low', 'medium', 'high', 'xhigh'],
    addable: true,
    single: true,
  },
  'kimi-code': {
    kind: 'kimi-code',
    title: t('Kimi Code (подписка)'),
    description: t('Агент Claude Code на модели Kimi по ключу из консоли Kimi Code.'),
    auth: 'api-key',
    icon: 'zap',
    caps: { ...AGENT_CAPS, limits: 'none' },
    // id моделей — из документации Kimi Code (Models); 1M контекста — только у тарифов Pro и выше, окно задаём 256K
    models: [
      { value: 'k3.1-pro', displayName: 'K3.1 Pro' },
      { value: 'k3.1-pro-highspeed', displayName: 'K3.1 Pro Highspeed' },
      { value: 'k3', displayName: 'K3' },
      { value: 'k3-256k', displayName: 'K3 256K' },
      { value: 'kimi-for-coding', displayName: 'K2.8 Preview' },
      { value: 'kimi-for-coding-highspeed', displayName: 'K2.7 Code HighSpeed' },
    ],
    defaultModel: 'k3.1-pro',
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    addable: true,
    single: true,
  },
  'local-openai': {
    kind: 'local-openai',
    title: t('OpenAI-совместимый сервис'),
    description: t('Любой сервер с OpenAI-совместимым API: на этой машине (Ollama, vLLM, LM Studio) или в облаке (DeepSeek, OpenRouter, Qwen, Gemini) — по адресу и ключу.'),
    auth: 'endpoint',
    icon: 'server',
    caps: { ...CHAT_CAPS, images: false },
    models: [],
    defaultModel: '',
    efforts: [],
    addable: true,
  },
}

/** Порядок провайдеров в окне «Аккаунты». */
export const PROVIDER_ORDER: ProviderKind[] = ['claude-subscription', 'anthropic-api', 'codex-chatgpt', 'openai-api', 'grok-subscription', 'kimi-code', 'local-openai']

export const MAIN_CLAUDE_ID = 'claude-main'

export interface AccountIdentity {
  email?: string
  organization?: string
  plan?: string
}

export interface AccountCheck {
  at: number
  ok: boolean
  message: string
}

/** Аккаунт в окне (без секретов). */
export interface AccountInfo {
  id: string
  provider: ProviderKind
  label: string
  /** основной вход Claude Code — не удаляется и не переименовывается в другой провайдер */
  builtin?: boolean
  /** своя изолированная папка (доп. Claude, Grok): вход живёт там, а не в ~/.claude или ~/.grok */
  isolated?: boolean
  baseUrl?: string
  model?: string
  /** модели, которые сообщил сервер при проверке (локальные, OpenAI) */
  models?: string[]
  keyHint?: string
  hasKey?: boolean
  /** anthropic-api: разрешён агентный режим (Claude Code на этом ключе) */
  agentMode?: boolean
  /** вход выполнен (для аккаунтов со входом) */
  signedIn?: boolean
  identity?: AccountIdentity
  check?: AccountCheck
  createdAt: number
}

export interface AccountInput {
  provider: ProviderKind
  label?: string
  baseUrl?: string
  model?: string
  agentMode?: boolean
}

export interface AccountPatch {
  label?: string
  baseUrl?: string
  model?: string
  agentMode?: boolean
}

export const ACCOUNT_ID_RE = /^[a-z0-9][a-z0-9-]{2,63}$/

/** Состояние входа по ссылке/коду (доп. Claude, Grok). */
export interface LoginState {
  accountId: string
  provider: ProviderKind
  state: 'starting' | 'waiting' | 'checking' | 'connected' | 'failed' | 'cancelled'
  url?: string
  /** код устройства (Grok): его вводят на странице */
  userCode?: string
  /** нужно вставить код со страницы (Claude) */
  needsCode?: boolean
  error?: string
  expiresAt?: number
}

/** Итог проверки сети до хоста. */
export interface NetCheck {
  host: string
  ok: boolean
  status?: number
  ms: number
  message: string
}

/** Хосты для «Проверить сеть»: у API ответ 401 без ключа = прокси пропускает, 403 «Request not allowed» = мимо прокси. */
export const NET_CHECK_HOSTS = ['api.anthropic.com', 'api.openai.com', 'chatgpt.com', 'cli-chat-proxy.grok.com']

/** Ключ API в разумном виде (без пробелов, 8–512 символов). Возвращает текст ошибки или null. */
export function apiKeyProblem(key: string): string | null {
  const k = key.trim()
  if (k.length < 8 || k.length > 512) return t('Ключ выглядит неполным: от 8 до 512 символов')
  if (/\s/.test(k)) return t('В ключе не должно быть пробелов и переводов строки')
  return null
}

/** Частный или локальный IPv4 / IPv6 loopback. */
export function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '')
  if (h === 'localhost' || h === '::1') return true
  const ip = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h)
  if (!ip) return false
  const [a, b] = [Number(ip[1]), Number(ip[2])]
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
}

/** Адрес на этой машине, в частной сети или однословное имя внутренней сети: туда — напрямую, мимо прокси. */
export function isLocalEndpoint(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase()
    return isPrivateHost(host) || (!host.includes('.') && !host.includes(':') && !host.includes('['))
  } catch {
    return false
  }
}

export function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '')
  return h === 'localhost' || h === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h)
}

/**
 * Адрес OpenAI-совместимого сервиса → нормализованный base URL (без завершающего «/») или ошибка.
 * Любой http(s)-адрес без логина, параметров и якоря; обычный http — только на этой машине, частных адресах и
 * однословных именах внутренней сети (ключ по открытому каналу в интернет не уходит).
 */
export function normalizeLocalEndpoint(raw: string): { url: string } | { error: string } {
  let u: URL
  try {
    u = new URL(raw.trim())
  } catch {
    return { error: t('Это не адрес: нужно вида http://localhost:11434/v1') }
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return { error: t('Только http или https') }
  if (u.username || u.password || u.search || u.hash) return { error: t('В адресе не должно быть логина, параметров и якоря') }
  const host = u.hostname.toLowerCase()
  const intranet = !host.includes('.') && !host.includes(':')
  if (u.protocol === 'http:' && !isPrivateHost(host) && !intranet) return { error: t('Обычный http — только для этой машины и частных адресов; для доменов нужен https') }
  return { url: `${u.origin}${u.pathname}`.replace(/\/+$/, '') }
}

/** Как аккаунт входит: основной Claude — вход Claude Code, дополнительный — свой вход в изолированной папке. */
export function authOf(a: Pick<AccountInfo, 'provider' | 'builtin'>): AuthKind {
  if (a.provider === 'claude-subscription') return a.builtin ? 'claude-main' : 'claude-login'
  return PROVIDERS[a.provider].auth
}

/** Может ли аккаунт вести чат прямо сейчас (для выбора в «Новый чат с…»). null — может. */
export function accountUsable(a: AccountInfo): string | null {
  const spec = PROVIDERS[a.provider]
  const auth = authOf(a)
  if (spec.unavailable) return spec.unavailable
  if (auth === 'api-key' && !a.hasKey) return t('Не задан ключ API')
  if (auth === 'endpoint' && !a.baseUrl) return t('Не задан адрес сервера')
  if (auth === 'endpoint' && !(a.model || a.models?.length)) return t('Не выбрана модель — нажмите «Проверить»')
  if ((auth === 'grok-login' || auth === 'claude-login') && !a.signedIn) return t('Нужно войти')
  // Codex — обычный вход пользователя: годится, когда «Проверить» его подтвердила
  if (auth === 'codex-login' && !(a.signedIn && a.check?.ok)) return t('Нажмите «Проверить»: нужен вход Codex')
  return null
}

/** Агент Claude Code: подписка Claude, Kimi Code (Claude Code на модели Kimi) и ключ Claude API в агентном режиме. */
export function isClaudeCodeAgent(provider: ProviderKind, surface?: 'chat' | 'agent'): boolean {
  return provider === 'claude-subscription' || provider === 'kimi-code' || (provider === 'anthropic-api' && surface === 'agent')
}

/** Адрес Kimi Code аккаунта: только из KIMI_ENDPOINTS, иначе международный. */
export function kimiEndpointOf(a: Pick<AccountInfo, 'baseUrl'>): string {
  return (KIMI_ENDPOINTS as readonly string[]).includes(a.baseUrl ?? '') ? a.baseUrl! : KIMI_DEFAULT_ENDPOINT
}

/** Возможности сессии этого аккаунта (anthropic-api в агентном режиме — как Claude Code). */
export function capsOf(a: Pick<AccountInfo, 'provider'>, surface: 'chat' | 'agent' = 'chat'): Capabilities {
  if (a.provider === 'anthropic-api' && surface === 'agent') return { ...AGENT_CAPS, limits: 'none' }
  return PROVIDERS[a.provider].caps
}

/** Модель по умолчанию для нового чата этого аккаунта. */
export function defaultModelOf(a: AccountInfo): string {
  return a.model || a.models?.[0] || PROVIDERS[a.provider].defaultModel
}

/** Список моделей для выбора в чате. */
export function modelOptionsOf(a: AccountInfo): ModelOption[] {
  const spec = PROVIDERS[a.provider]
  if (a.provider === 'local-openai') return (a.models ?? (a.model ? [a.model] : [])).map((m) => ({ value: m, displayName: m }))
  // Codex: модели, которые он сам назвал при «Проверить» (model/list), — их список меняется чаще выпусков приложения
  if (a.provider === 'codex-chatgpt' && a.models?.length) return a.models.map((m) => spec.models.find((x) => x.value === m) ?? { value: m, displayName: m })
  if (a.provider === 'openai-api' && a.models?.length) {
    const chat = a.models.filter((m) => /^(gpt-|o\d|chatgpt-)/.test(m) && !/(audio|realtime|transcribe|tts|image|embedding|search|moderation)/.test(m))
    if (chat.length) return chat.slice(0, 40).map((m) => ({ value: m, displayName: m }))
  }
  return spec.models
}

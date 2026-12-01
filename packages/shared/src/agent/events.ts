/**
 * Нормализованный поток событий агента — одинаковый для всех провайдеров (Claude, Codex, Grok, API).
 * Чат складывает события в элементы ленты (transcript.ts). Каждое событие уходит в окно в конверте
 * {sessionId, seq, ts, event}; по seq окно переподключается без потерь.
 */

/** Все провайдеры — один список: из него тип и проверки запросов (IPC окна, утилита движка); новый — только сюда. */
export const PROVIDER_KINDS = ['claude-subscription', 'anthropic-api', 'codex-chatgpt', 'openai-api', 'grok-subscription', 'kimi-code', 'local-openai'] as const
export type ProviderKind = (typeof PROVIDER_KINDS)[number]

export type PermissionModeId = 'default' | 'acceptEdits' | 'plan' | 'auto' | 'dontAsk' | 'bypassPermissions'
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

export type ToolKind = 'shell' | 'edit' | 'write' | 'read' | 'search' | 'web' | 'mcp' | 'agent' | 'todo' | 'question' | 'plan' | 'other'

export interface TokenUsage {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export interface TodoItem {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
  activeForm?: string
}

export interface LimitWindow {
  /** доля 0..1 */
  utilization: number
  resetsAt?: number
}

export interface LimitsSnapshot {
  source: 'oauth-usage' | 'stream' | 'codex'
  /** чьи лимиты: нет — основной вход Claude; есть — аккаунт чата (доп. Claude), в общие лимиты не сливается */
  accountId?: string
  fiveHour?: LimitWindow
  sevenDay?: LimitWindow
  /** недельные лимиты по моделям (Opus, Sonnet) */
  perModel?: { name: string; utilization: number; resetsAt?: number }[]
  overage?: { enabled: boolean; usedCredits?: number; monthlyLimit?: number; utilization?: number }
  /** статус лимита из потока Claude Code: allowed, allowed_warning (на исходе), rejected */
  status?: string
  fetchedAt: number
}

/**
 * Откат файлов к состоянию до сообщения пользователя (чекпойнты Claude Code, `Query.rewindFiles`). Список файлов и
 * строки — у предпросмотра (dryRun); у настоящего отката — список из предпросмотра перед ним.
 */
export interface RewindResult {
  canRewind: boolean
  error?: string
  /** пути как их отдал Claude Code (абсолютные) */
  files?: string[]
  insertions?: number
  deletions?: number
  /** сколько файлов не тронуто: ссылки и прочие не обычные файлы (только у настоящего отката) */
  skippedLinks?: number
}

export interface QuestionOption {
  label: string
  description: string
  preview?: string
}

export interface Question {
  question: string
  header: string
  multiSelect: boolean
  options: QuestionOption[]
}

export type InteractionRequest =
  | {
      kind: 'permission'
      requestId: string
      toolUseId: string
      toolName: string
      input: unknown
      title?: string
      description?: string
      reason?: string
      blockedPath?: string
      /** можно ли предложить «Всегда разрешать» */
      canRemember: boolean
      /** что запишет «Всегда»: правило и место записи (destination из SDK) */
      remember?: { text: string; destination: string }[]
      /** открыть карточку на отказе (опасное действие) */
      defaultToNo?: boolean
    }
  | { kind: 'question'; requestId: string; toolUseId: string; questions: Question[] }
  | { kind: 'plan'; requestId: string; toolUseId: string; markdown: string; filePath?: string; nextModes: PermissionModeId[] }

export type InteractionResponse =
  | { kind: 'permission'; decision: 'once' | 'session' | 'always' | 'deny'; message?: string }
  | { kind: 'question'; answers: Record<string, string | string[]>; notes?: Record<string, string> }
  | { kind: 'plan'; decision: 'approve'; nextMode: PermissionModeId }
  | { kind: 'plan'; decision: 'revise'; feedback: string }

export interface ContentImage {
  mediaType: string
  /** base64 без префикса data: */
  data: string
}

/** Кнопка под предупреждением в ленте: «Доверять папке…» у недоверенной папки чата (подтверждение — окном Windows в main). */
export type NoticeAction = { kind: 'trust-folder'; path: string }

export interface UserTurnInput {
  text: string
  images?: ContentImage[]
  /** блоки перед запросом, которых нет в ленте как текста запроса: вывод команд «!» (`<bash-input>`, `<bash-stdout>`) */
  context?: string[]
}

export type StopReason = 'end_turn' | 'interrupted' | 'max_turns' | 'max_budget' | 'refusal' | 'max_tokens' | 'error'

export type ErrorCode =
  | 'AUTH_EXPIRED'
  | 'GEO_BLOCKED'
  | 'RATE_LIMITED'
  | 'CLI_NOT_FOUND'
  | 'CLI_CRASHED'
  | 'POLICY_BLOCKED'
  | 'PROXY_UNREACHABLE'
  | 'CREDITS_REQUIRED'
  /** «Работать только при подключённом VPN»: внутренней сети нет — запрос не отправлен, идущий ход остановлен */
  | 'VPN_DOWN'
  | 'INTERNAL'

/** Команда «/имя» агента: встроенная Claude Code или скил / команда пользователя, проекта, плагина. */
export interface SlashCommandInfo {
  name: string
  description?: string
  argumentHint?: string
  /** встроенная команда Claude Code (/compact, /context…), а не скил */
  builtin?: boolean
}

export type AgentEvent =
  | {
      type: 'session.started'
      nativeId: string
      model: string
      cwd?: string
      mode?: string
      tools: string[]
      slashCommands: string[]
      skills: string[]
      mcp: { name: string; status: string }[]
      engineVersion?: string
      apiKeySource?: string
    }
  | { type: 'session.state'; state: 'idle' | 'running' | 'requires_action' | 'hibernated' | 'closed' | 'starting' }
  /** полный список команд «/» с описаниями: при рукопожатии (до первого сообщения) и когда агент нашёл новые скилы */
  | { type: 'commands.updated'; commands: SlashCommandInfo[] }
  | { type: 'user.message'; id: string; text: string; images?: number; queued?: boolean }
  | { type: 'turn.started'; turnId: string }
  | { type: 'message.started'; messageId: string; parentToolUseId?: string; model?: string }
  | { type: 'text.delta'; messageId: string; index: number; text: string; parentToolUseId?: string }
  | { type: 'thinking.delta'; messageId: string; index: number; text: string; parentToolUseId?: string }
  | { type: 'text.final'; messageId: string; index: number; text: string; parentToolUseId?: string }
  | { type: 'thinking.final'; messageId: string; index: number; text: string; parentToolUseId?: string }
  | { type: 'tool.started'; toolUseId: string; name: string; kind: ToolKind; parentToolUseId?: string }
  | { type: 'tool.input'; toolUseId: string; input: unknown; partial: boolean; name?: string; parentToolUseId?: string }
  | { type: 'tool.progress'; toolUseId: string; elapsedSec: number }
  | { type: 'tool.result'; toolUseId: string; ok: boolean; text?: string; truncated?: boolean; structured?: unknown }
  | { type: 'interaction.requested'; request: InteractionRequest }
  | { type: 'interaction.resolved'; requestId: string; outcome: 'answered' | 'cancelled'; summary?: string }
  | { type: 'todos.updated'; items: TodoItem[] }
  | {
      type: 'subagent.updated'
      taskId: string
      toolUseId?: string
      description: string
      agentType?: string
      status: 'running' | 'completed' | 'failed' | 'stopped'
      summary?: string
      lastTool?: string
      tokens?: number
    }
  | { type: 'usage.updated'; usage: TokenUsage; costUsd?: number }
  | { type: 'context.updated'; usedTokens: number; maxTokens: number; percent: number; model?: string }
  | { type: 'limits.updated'; snapshot: LimitsSnapshot }
  | { type: 'compacted'; trigger: 'manual' | 'auto'; preTokens?: number }
  /** режим разрешений сменился: выбор в шапке, одобрение плана или сам агент */
  | { type: 'mode.changed'; mode: PermissionModeId }
  | { type: 'notice'; level: 'info' | 'warning'; text: string; action?: NoticeAction }
  /** короткий заголовок сессии, который придумал Claude Code (generate_session_title, как в расширении VS Code) */
  | { type: 'session.title'; title: string }
  | { type: 'error'; code: ErrorCode; message: string; retryable: boolean }
  | { type: 'turn.completed'; turnId: string; stop: StopReason; durationMs: number; costUsd?: number; numTurns?: number }

export interface AgentEnvelope {
  sessionId: string
  seq: number
  ts: number
  event: AgentEvent
}

export interface ModelChoice {
  value: string
  displayName: string
  description?: string
  efforts?: Effort[]
  supportsAuto?: boolean
}

export interface Capabilities {
  tools: boolean
  fileAccess: 'none' | 'workspace'
  permissions: boolean
  questions: boolean
  planMode: boolean
  resume: 'native' | 'replay'
  images: boolean
  limits: 'oauth-usage' | 'codex' | 'none'
}

/** Как открыть сессию: новая, продолжить существующую или форк. */
export interface OpenSessionRequest {
  /** id вкладки чата (стабилен между перезапусками приложения) */
  chatId: string
  provider: ProviderKind
  accountId?: string
  cwd: string
  model?: string
  effort?: Effort
  mode?: PermissionModeId
  origin?: { type: 'new' } | { type: 'resume'; nativeId: string } | { type: 'fork'; nativeId: string; atMessageId?: string }
  /** anthropic-api: «чат» (Messages API) или «агент» (Claude Code на этом ключе) */
  surface?: 'chat' | 'agent'
  /** чат по API при продолжении показывает прошлую историю в ленте (не нужно, если лента уже есть) */
  replayHistory?: boolean
  /** агент Claude: своя инструкция этого чата — дописывается к системному промпту Claude Code */
  appendPrompt?: string
}

export interface SessionInfo {
  chatId: string
  provider: ProviderKind
  accountId?: string
  surface?: 'chat' | 'agent'
  nativeId: string | null
  cwd: string
  model?: string
  effort?: Effort
  mode?: PermissionModeId
  state: 'idle' | 'running' | 'requires_action' | 'hibernated' | 'closed' | 'starting'
  caps: Capabilities
  title?: string
  lastSeq: number
}

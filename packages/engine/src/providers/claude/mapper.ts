import type { AgentEvent, ErrorCode, LimitsSnapshot, SlashCommandInfo, StopReason, TodoItem } from '@efpat/shared/agent'
import { sessionTitle, toolKindOf } from '@efpat/shared/agent'
import { t } from '@efpat/shared/i18n'

export { toolKindOf }

const MAX_RESULT_CHARS = 30_000

/** Текст результата инструмента: строка или блоки (text / image / document). */
export function flattenToolResult(content: unknown): { text: string; truncated: boolean } {
  let text = ''
  if (typeof content === 'string') text = content
  else if (Array.isArray(content)) {
    text = content
      .map((b: { type?: string; text?: string }) => (b?.type === 'text' ? (b.text ?? '') : b?.type === 'image' ? t('[изображение]') : b?.type ? `[${b.type}]` : ''))
      .join('\n')
  }
  // ANSI и NUL — мусор для интерфейса
  text = text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\u0000/g, '')
  if (text.length > MAX_RESULT_CHARS) return { text: text.slice(0, MAX_RESULT_CHARS), truncated: true }
  return { text, truncated: false }
}

function fraction(v: unknown): number | undefined {
  const n = Number(v)
  return Number.isFinite(n) ? Math.max(0, n) : undefined
}

/** rate_limit_event → снимок лимитов (utilization здесь — доля 0..1). */
export function limitsFromStream(info: Record<string, unknown>): LimitsSnapshot | null {
  const uw = info.unifiedWindows as Record<string, { utilization?: number; resetsAt?: number }> | undefined
  if (!uw) return null
  const win = (w?: { utilization?: number; resetsAt?: number }) =>
    w && fraction(w.utilization) !== undefined ? { utilization: fraction(w.utilization)!, resetsAt: w.resetsAt ? w.resetsAt * 1000 : undefined } : undefined
  const status = typeof info.status === 'string' ? info.status.slice(0, 40) : undefined
  return { source: 'stream', fiveHour: win(uw.five_hour), sevenDay: win(uw.seven_day), ...(status ? { status } : {}), fetchedAt: Date.now() }
}

type Msg = Record<string, any>

export { sessionTitle }


/** Команды SDK (рукопожатие, commands_changed) → список «/» для поля ввода; имена без «/», дубли убраны. */
export function mapCommands(list: unknown[]): SlashCommandInfo[] {
  const seen = new Set<string>()
  const out: SlashCommandInfo[] = []
  for (const c of list as Msg[]) {
    const name = typeof c?.name === 'string' ? c.name.replace(/^\//, '') : ''
    if (!name || seen.has(name)) continue
    seen.add(name)
    out.push({
      name,
      description: typeof c.description === 'string' && c.description ? c.description : undefined,
      argumentHint: typeof c.argumentHint === 'string' && c.argumentHint ? c.argumentHint : undefined,
      builtin: c.builtin === true ? true : undefined,
    })
  }
  return out
}

/**
 * Сообщения Agent SDK → события приложения. Состояние: какие блоки уже шли потоком,
 * чтобы финальный текст лёг в тот же элемент ленты, и соответствие индекса блока вызову инструмента.
 */
export class ClaudeMapper {
  /** messageId → [{index, type}] в порядке потока */
  private streamed = new Map<string, { index: number; type: string; used?: boolean }[]>()
  private toolByIndex = new Map<string, string>()
  private seenTools = new Set<string>()
  private synthetic = new Map<string, number>()
  interrupted = false
  /** состояние по словам самого Claude Code: ход идёт и без нашего сообщения (отчёт субагента, уведомление фоновой задачи) */
  private cliState = 'idle'
  /** живые фоновые задачи — субагенты, фоновые команды; ambient (наблюдатели) не в счёт */
  private backgroundTasks = 0

  /** Процесс работает сам — свой ход или фоновые задачи: усыпить его — оборвать работу. */
  get busy(): boolean {
    return this.cliState !== 'idle' || this.backgroundTasks > 0
  }

  map(m: Msg): AgentEvent[] {
    switch (m.type) {
      case 'stream_event':
        return this.mapStream(m)
      case 'assistant':
        return this.mapAssistant(m)
      case 'user':
        return this.mapUser(m)
      case 'system':
        return this.mapSystem(m)
      case 'rate_limit_event': {
        const snap = limitsFromStream(m.rate_limit_info ?? {})
        return snap ? [{ type: 'limits.updated', snapshot: snap }] : []
      }
      case 'result':
        return this.mapResult(m)
      default:
        return []
    }
  }

  private mapStream(m: Msg): AgentEvent[] {
    const ev = m.event ?? {}
    const parent = m.parent_tool_use_id ?? undefined
    const messageId: string = m.api_message_id ?? ev.message?.id ?? 'msg'
    switch (ev.type) {
      case 'message_start':
        return [{ type: 'message.started', messageId: ev.message?.id ?? messageId, parentToolUseId: parent, model: ev.message?.model }]
      case 'content_block_start': {
        const block = ev.content_block ?? {}
        const list = this.streamed.get(messageId) ?? []
        list.push({ index: ev.index, type: block.type })
        this.streamed.set(messageId, list)
        if (block.type === 'tool_use') {
          this.toolByIndex.set(`${messageId}:${ev.index}`, block.id)
          this.seenTools.add(block.id)
          return [{ type: 'tool.started', toolUseId: block.id, name: block.name, kind: toolKindOf(block.name), parentToolUseId: parent }]
        }
        return []
      }
      case 'content_block_delta': {
        const d = ev.delta ?? {}
        if (d.type === 'text_delta' && d.text) return [{ type: 'text.delta', messageId, index: ev.index, text: d.text, parentToolUseId: parent }]
        if (d.type === 'thinking_delta' && d.thinking) return [{ type: 'thinking.delta', messageId, index: ev.index, text: d.thinking, parentToolUseId: parent }]
        if (d.type === 'input_json_delta' && d.partial_json) {
          const toolUseId = this.toolByIndex.get(`${messageId}:${ev.index}`)
          if (toolUseId) return [{ type: 'tool.input', toolUseId, input: d.partial_json, partial: true }]
        }
        return []
      }
      default:
        return []
    }
  }

  /** Индекс блока для финального сообщения: первый ещё не закрытый блок того же типа. */
  private claimIndex(messageId: string, type: string): number {
    const list = this.streamed.get(messageId)
    const hit = list?.find((b) => b.type === type && !b.used)
    if (hit) {
      hit.used = true
      return hit.index
    }
    const n = (this.synthetic.get(messageId) ?? 100) + 1
    this.synthetic.set(messageId, n)
    return n
  }

  private mapAssistant(m: Msg): AgentEvent[] {
    const msg = m.message ?? {}
    const messageId: string = msg.id ?? m.uuid
    const parent = m.parent_tool_use_id ?? undefined
    const out: AgentEvent[] = []
    for (const block of (msg.content ?? []) as Msg[]) {
      if (block.type === 'text') {
        out.push({ type: 'text.final', messageId, index: this.claimIndex(messageId, 'text'), text: block.text ?? '', parentToolUseId: parent })
      } else if (block.type === 'thinking') {
        out.push({ type: 'thinking.final', messageId, index: this.claimIndex(messageId, 'thinking'), text: block.thinking ?? '', parentToolUseId: parent })
      } else if (block.type === 'tool_use') {
        if (!this.seenTools.has(block.id)) {
          this.seenTools.add(block.id)
          out.push({ type: 'tool.started', toolUseId: block.id, name: block.name, kind: toolKindOf(block.name), parentToolUseId: parent })
        }
        this.claimIndex(messageId, 'tool_use')
        out.push({ type: 'tool.input', toolUseId: block.id, input: block.input, partial: false, name: block.name, parentToolUseId: parent })
        if (block.name === 'TodoWrite' && Array.isArray(block.input?.todos)) {
          out.push({ type: 'todos.updated', items: (block.input.todos as TodoItem[]).map((x) => ({ content: x.content, status: x.status, activeForm: x.activeForm })) })
        }
      }
    }
    // у ответа-ошибки Claude Code — только категория (unknown, server_error…); подробности приходят в result следом,
    // поэтому безликую категорию в ленту не выводим — иначе рядом с понятной ошибкой стояло бы «unknown»
    if (m.error && errorCode(String(m.error)) !== 'INTERNAL') out.push({ type: 'error', code: errorCode(String(m.error)), message: errorText(String(m.error)), retryable: true })
    return out
  }

  private mapUser(m: Msg): AgentEvent[] {
    const content = m.message?.content
    if (!Array.isArray(content)) return []
    const out: AgentEvent[] = []
    const results = content.filter((b: Msg) => b?.type === 'tool_result')
    for (const b of results as Msg[]) {
      const { text, truncated } = flattenToolResult(b.content)
      out.push({
        type: 'tool.result',
        toolUseId: b.tool_use_id,
        ok: !b.is_error,
        text,
        truncated,
        structured: results.length === 1 ? m.tool_use_result : undefined,
      })
    }
    return out
  }

  private mapSystem(m: Msg): AgentEvent[] {
    switch (m.subtype) {
      case 'init':
        return [
          {
            type: 'session.started',
            nativeId: m.session_id,
            model: m.model,
            cwd: m.cwd,
            mode: m.permissionMode,
            tools: m.tools ?? [],
            slashCommands: m.slash_commands ?? [],
            skills: m.skills ?? [],
            mcp: (m.mcp_servers ?? []).map((s: Msg) => ({ name: s.name, status: s.status })),
            engineVersion: m.claude_code_version,
            apiKeySource: m.apiKeySource,
          },
        ]
      case 'session_state_changed':
        this.cliState = m.state
        return [{ type: 'session.state', state: m.state }]
      case 'background_tasks_changed':
        this.backgroundTasks = Array.isArray(m.tasks) ? m.tasks.filter((x: Msg) => !x?.ambient).length : 0
        return []
      case 'session_title_changed': {
        const title = sessionTitle(m.title)
        return title ? [{ type: 'session.title', title }] : []
      }
      case 'commands_changed':
        return Array.isArray(m.commands) ? [{ type: 'commands.updated', commands: mapCommands(m.commands) }] : []
      case 'status':
        return m.permissionMode ? [{ type: 'mode.changed', mode: m.permissionMode }] : []
      case 'task_started':
        return [{ type: 'subagent.updated', taskId: m.task_id, toolUseId: m.tool_use_id, description: m.description ?? '', agentType: m.subagent_type, status: 'running' }]
      case 'task_progress':
        return [
          {
            type: 'subagent.updated',
            taskId: m.task_id,
            toolUseId: m.tool_use_id,
            description: m.description ?? '',
            agentType: m.subagent_type,
            status: 'running',
            lastTool: m.last_tool_name,
            tokens: m.usage?.total_tokens,
            summary: m.summary,
          },
        ]
      case 'task_notification':
        return [
          {
            type: 'subagent.updated',
            taskId: m.task_id,
            toolUseId: m.tool_use_id,
            description: '',
            status: m.status === 'completed' ? 'completed' : m.status === 'failed' ? 'failed' : 'stopped',
            summary: m.summary,
            tokens: m.usage?.total_tokens,
          },
        ]
      case 'compact_boundary':
        return [{ type: 'compacted', trigger: m.compact_metadata?.trigger === 'manual' ? 'manual' : 'auto', preTokens: m.compact_metadata?.pre_tokens }]
      case 'api_retry':
        return [{ type: 'notice', level: 'warning', text: t('Повтор запроса к модели (попытка {attempt})', { attempt: m.attempt ?? '?' }) }]
      case 'local_command_output':
        return m.content ? [{ type: 'notice', level: 'info', text: String(m.content).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '') }] : []
      default:
        return []
    }
  }

  private mapResult(m: Msg): AgentEvent[] {
    const out: AgentEvent[] = []
    const u = m.usage ?? {}
    out.push({
      type: 'usage.updated',
      usage: {
        input: u.input_tokens ?? 0,
        output: u.output_tokens ?? 0,
        cacheRead: u.cache_read_input_tokens ?? 0,
        cacheWrite: u.cache_creation_input_tokens ?? 0,
      },
      costUsd: m.total_cost_usd,
    })
    let stop: StopReason = 'end_turn'
    if (m.subtype === 'error_max_turns') stop = 'max_turns'
    else if (m.subtype === 'error_max_budget_usd') stop = 'max_budget'
    else if (m.subtype === 'error_during_execution') stop = this.interrupted ? 'interrupted' : 'error'
    else if (m.stop_reason === 'refusal') stop = 'refusal'
    else if (m.stop_reason === 'max_tokens') stop = 'max_tokens'
    if (m.is_error && stop === 'end_turn') stop = 'error'
    if (stop === 'error') {
      const raw = [m.result, ...(Array.isArray(m.errors) ? m.errors : [])].filter(Boolean).join('; ')
      out.push({ type: 'error', code: errorCode(raw, m.api_error_status), message: errorText(raw, m.api_error_status), retryable: true })
    }
    out.push({ type: 'turn.completed', turnId: '', stop, durationMs: m.duration_ms ?? 0, costUsd: m.total_cost_usd, numTurns: m.num_turns })
    this.interrupted = false
    return out
  }
}

export function errorCode(text: string, status?: number | null): ErrorCode {
  if (status === 401 || /authentication|invalid.*token|401/i.test(text)) return 'AUTH_EXPIRED'
  if (status === 403 || /Request not allowed|403/i.test(text)) return 'GEO_BLOCKED'
  if (status === 429 || /rate.?limit|429|usage limit/i.test(text)) return 'RATE_LIMITED'
  if (/credits_required/i.test(text)) return 'CREDITS_REQUIRED'
  if (/not found|ENOENT|failed to launch/i.test(text)) return 'CLI_NOT_FOUND'
  if (/exited with code|crash/i.test(text)) return 'CLI_CRASHED'
  return 'INTERNAL'
}

export function errorText(text: string, status?: number | null): string {
  switch (errorCode(text, status)) {
    case 'AUTH_EXPIRED':
      return t('Вход в Claude истёк — выполните вход заново (claude в терминале или «Аккаунты»).')
    case 'GEO_BLOCKED':
      return t('Запрос отклонён (403). Похоже, он прошёл мимо прокси — проверьте настройки прокси.')
    case 'RATE_LIMITED':
      return t('Исчерпан лимит подписки или частоты запросов. Подождите или смените модель.')
    case 'CREDITS_REQUIRED':
      return t('Нужно пополнение кредитов для продолжения.')
    default:
      return text || t('Ошибка выполнения')
  }
}

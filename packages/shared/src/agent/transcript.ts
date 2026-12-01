import type {
  AgentEnvelope,
  AgentEvent,
  ErrorCode,
  InteractionRequest,
  LimitsSnapshot,
  NoticeAction,
  PermissionModeId,
  SlashCommandInfo,
  StopReason,
  TodoItem,
  TokenUsage,
  ToolKind,
} from './events'
import { t } from '../i18n'

/** Элемент ленты чата/транскрипта. Изменённый элемент заменяется новым объектом (для React.memo). */
export type TranscriptItem =
  | { kind: 'prompt'; id: string; text: string; images?: number; queued?: boolean; ts: number }
  | { kind: 'text'; id: string; text: string; streaming: boolean; parentToolUseId?: string }
  | { kind: 'thinking'; id: string; text: string; streaming: boolean; parentToolUseId?: string }
  | {
      kind: 'tool'
      id: string
      name: string
      toolKind: ToolKind
      input: unknown
      inputPartial: boolean
      status: 'running' | 'done' | 'error' | 'stopped'
      result?: { ok: boolean; text?: string; truncated?: boolean; structured?: unknown }
      parentToolUseId?: string
      elapsedSec?: number
      startedAt: number
    }
  | { kind: 'interaction'; id: string; request: InteractionRequest; state: 'pending' | 'answered' | 'cancelled'; summary?: string }
  | { kind: 'notice'; id: string; level: 'info' | 'warning'; text: string; action?: NoticeAction }
  | { kind: 'error'; id: string; code: ErrorCode; message: string }
  | { kind: 'turn'; id: string; stop: StopReason; durationMs: number; costUsd?: number }
  | { kind: 'compacted'; id: string; trigger: 'manual' | 'auto'; preTokens?: number }
  /** сворачиваемый блок с заголовком: план, сводка сжатия, итог субагента, вывод команды (транскрипты) */
  | { kind: 'summary'; id: string; title: string; text: string; open?: boolean }

export interface SubagentInfo {
  taskId: string
  toolUseId?: string
  description: string
  agentType?: string
  status: 'running' | 'completed' | 'failed' | 'stopped'
  summary?: string
  lastTool?: string
  tokens?: number
}

export type SessionStateName = 'idle' | 'running' | 'requires_action' | 'hibernated' | 'closed' | 'starting'

/**
 * Сборщик ленты из событий агента. Держит элементы верхнего уровня и вложенные (действия субагента
 * под его вызовом Agent). apply() возвращает true, если что-то изменилось.
 */
export class TranscriptBuilder {
  items: TranscriptItem[] = []
  /** заголовок сессии от Claude Code (короткий, по сути задачи) — им называется вкладка */
  title?: string
  /** вложенные элементы по toolUseId вызова Agent */
  children = new Map<string, TranscriptItem[]>()
  todos: TodoItem[] = []
  subagents = new Map<string, SubagentInfo>()
  usage: TokenUsage | null = null
  costUsd: number | undefined
  context: { usedTokens: number; maxTokens: number; percent: number; model?: string } | null = null
  /** лимиты подписки этого чата (Codex: окно 5 ч и неделя); лимиты Claude — общие, в строке состояния */
  limits: LimitsSnapshot | null = null
  session: Extract<AgentEvent, { type: 'session.started' }> | null = null
  /** команды «/» с описаниями (null — агент ещё не прислал; тогда есть только имена из session.slashCommands) */
  commands: SlashCommandInfo[] | null = null
  state: SessionStateName = 'starting'
  mode: PermissionModeId | null = null
  lastSeq = 0
  version = 0

  private where = new Map<string, { list: TranscriptItem[]; idx: number }>()
  private seq = 0
  /** total_cost_usd текущего процесса CLI: он копится с запуска процесса и обнуляется при перезапуске */
  private procCost = 0

  private listFor(parentToolUseId?: string): TranscriptItem[] {
    if (!parentToolUseId) return this.items
    let l = this.children.get(parentToolUseId)
    if (!l) {
      l = []
      this.children.set(parentToolUseId, l)
    }
    return l
  }

  private push(item: TranscriptItem, parentToolUseId?: string): void {
    const list = this.listFor(parentToolUseId)
    list.push(item)
    this.where.set(item.id, { list, idx: list.length - 1 })
  }

  private replace<T extends TranscriptItem>(id: string, fn: (it: T) => T): boolean {
    const w = this.where.get(id)
    if (!w) return false
    w.list[w.idx] = fn(w.list[w.idx] as T)
    return true
  }

  get(id: string): TranscriptItem | undefined {
    const w = this.where.get(id)
    return w ? w.list[w.idx] : undefined
  }

  apply(env: AgentEnvelope): boolean {
    if (env.seq <= this.lastSeq) return false
    this.lastSeq = env.seq
    const changed = this.applyEvent(env.event, env.ts)
    if (changed) this.version++
    return changed
  }

  private applyEvent(e: AgentEvent, ts: number): boolean {
    switch (e.type) {
      case 'session.started':
        this.session = e
        this.procCost = 0
        if (e.mode) this.mode = e.mode as PermissionModeId
        return true
      case 'mode.changed':
        this.mode = e.mode
        return true
      case 'commands.updated':
        this.commands = e.commands
        return true
      case 'session.title':
        this.title = e.title
        return true
      case 'session.state':
        this.state = e.state
        return true
      case 'user.message':
        this.push({ kind: 'prompt', id: e.id, text: e.text, images: e.images, queued: e.queued, ts })
        return true
      case 'turn.started':
        if (this.get(e.turnId)) this.replace(e.turnId, (it) => (it.kind === 'prompt' ? { ...it, queued: false } : it))
        return true
      case 'message.started':
        return false
      case 'text.delta':
      case 'thinking.delta': {
        const id = `${e.messageId}:${e.index}`
        const kind = e.type === 'text.delta' ? 'text' : 'thinking'
        if (!this.get(id)) this.push({ kind, id, text: e.text, streaming: true, parentToolUseId: e.parentToolUseId }, e.parentToolUseId)
        else this.replace(id, (it) => (it.kind === 'text' || it.kind === 'thinking' ? { ...it, text: it.text + e.text } : it))
        return true
      }
      case 'text.final':
      case 'thinking.final': {
        const id = `${e.messageId}:${e.index}`
        const kind = e.type === 'text.final' ? 'text' : 'thinking'
        if (!e.text && !this.get(id)) return false
        if (!this.get(id)) this.push({ kind, id, text: e.text, streaming: false, parentToolUseId: e.parentToolUseId }, e.parentToolUseId)
        else this.replace(id, (it) => (it.kind === 'text' || it.kind === 'thinking' ? { ...it, text: e.text || it.text, streaming: false } : it))
        return true
      }
      case 'tool.started':
        if (this.get(e.toolUseId)) return false
        this.push(
          {
            kind: 'tool',
            id: e.toolUseId,
            name: e.name,
            toolKind: e.kind,
            input: '',
            inputPartial: true,
            status: 'running',
            parentToolUseId: e.parentToolUseId,
            startedAt: ts,
          },
          e.parentToolUseId,
        )
        return true
      case 'tool.input':
        if (!this.get(e.toolUseId)) {
          this.push(
            {
              kind: 'tool',
              id: e.toolUseId,
              name: e.name ?? t('Инструмент'),
              toolKind: 'other',
              input: e.input,
              inputPartial: e.partial,
              status: 'running',
              parentToolUseId: e.parentToolUseId,
              startedAt: ts,
            },
            e.parentToolUseId,
          )
          return true
        }
        return this.replace(e.toolUseId, (it) =>
          it.kind === 'tool'
            ? { ...it, input: e.partial && typeof it.input === 'string' ? it.input + String(e.input) : e.input, inputPartial: e.partial }
            : it,
        )
      case 'tool.progress':
        return this.replace(e.toolUseId, (it) => (it.kind === 'tool' ? { ...it, elapsedSec: e.elapsedSec } : it))
      case 'tool.result':
        return this.replace(e.toolUseId, (it) =>
          it.kind === 'tool'
            ? {
                ...it,
                status: e.ok ? 'done' : 'error',
                result: { ok: e.ok, text: e.text, truncated: e.truncated, structured: e.structured },
              }
            : it,
        )
      case 'interaction.requested':
        this.push({ kind: 'interaction', id: e.request.requestId, request: e.request, state: 'pending' })
        return true
      case 'interaction.resolved':
        return this.replace(e.requestId, (it) => (it.kind === 'interaction' ? { ...it, state: e.outcome, summary: e.summary } : it))
      case 'todos.updated':
        this.todos = e.items
        return true
      case 'subagent.updated': {
        const key = e.toolUseId ?? e.taskId
        this.subagents.set(key, { ...this.subagents.get(key), ...e })
        return true
      }
      case 'usage.updated':
        this.usage = e.usage
        return true
      case 'context.updated':
        this.context = { usedTokens: e.usedTokens, maxTokens: e.maxTokens, percent: e.percent, model: e.model }
        return true
      case 'limits.updated':
        // лимиты этого чата (Codex, доп. аккаунт Claude); у основного входа — те же общие, строка берёт общие
        this.limits = e.snapshot
        return true
      case 'compacted':
        this.push({ kind: 'compacted', id: `compact:${++this.seq}`, trigger: e.trigger, preTokens: e.preTokens })
        return true
      case 'notice':
        this.push({ kind: 'notice', id: `notice:${++this.seq}`, level: e.level, text: e.text, ...(e.action ? { action: e.action } : {}) })
        return true
      case 'error':
        this.push({ kind: 'error', id: `error:${++this.seq}`, code: e.code, message: e.message })
        return true
      case 'turn.completed': {
        // всё, что ещё «шло», останавливаем: при прерывании инструменты и тексты не завершатся сами
        const finish = (list: TranscriptItem[]) => {
          for (let i = 0; i < list.length; i++) {
            const it = list[i]!
            if ((it.kind === 'text' || it.kind === 'thinking') && it.streaming) list[i] = { ...it, streaming: false }
            if (it.kind === 'tool' && it.status === 'running' && e.stop !== 'end_turn') list[i] = { ...it, status: 'stopped' }
            if (it.kind === 'interaction' && it.state === 'pending' && e.stop !== 'end_turn') list[i] = { ...it, state: 'cancelled' }
          }
        }
        finish(this.items)
        for (const l of this.children.values()) finish(l)
        // стоимость хода = прирост счётчика процесса; итог вкладки копится и через перезапуски процесса
        let turnCost: number | undefined
        if (e.costUsd !== undefined) {
          turnCost = Math.max(0, e.costUsd >= this.procCost ? e.costUsd - this.procCost : e.costUsd)
          this.procCost = e.costUsd
          this.costUsd = (this.costUsd ?? 0) + turnCost
        }
        this.push({ kind: 'turn', id: `turn:${e.turnId}:${++this.seq}`, stop: e.stop, durationMs: e.durationMs, costUsd: turnCost })
        return true
      }
    }
  }
}

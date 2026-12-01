import type { AgentEvent, ErrorCode, LimitsSnapshot, PermissionModeId, TodoItem } from '@efpat/shared/agent'
import { t } from '@efpat/shared/i18n'

// События codex app-server (уведомления item/*, turn/*, thread/*, account/*) → нормализованный поток ленты. Чистые
// функции и состояние элементов хода: команды копят вывод, правка файлов — по карточке на файл (ApplyPatch).

/** Поля элемента хода, которые нам нужны (v2/ThreadItem — плоский объект с полем type). */
export interface CodexItem {
  type: string
  id: string
  text?: string
  summary?: string[]
  content?: string[]
  command?: string
  cwd?: string
  status?: string
  exitCode?: number | null
  aggregatedOutput?: string | null
  changes?: Array<{ path: string; kind: { type: 'add' | 'delete' | 'update'; move_path?: string | null }; diff: string }>
  server?: string
  tool?: string
  arguments?: unknown
  result?: { content?: Array<{ type?: string; text?: string }> } | null
  error?: { message?: string } | null
  query?: string
}

export interface CodexRateLimitWindow {
  usedPercent: number
  windowDurationMins?: number | null
  resetsAt?: number | null
}

export interface CodexRateLimits {
  primary?: CodexRateLimitWindow | null
  secondary?: CodexRateLimitWindow | null
}

/**
 * Команда для показа: обёртку, которой Codex запускает всё, снимаем — `powershell.exe -NoProfile -Command '…'` на
 * Windows, `/bin/zsh -lc '…'` (bash, sh) в macOS и Linux.
 */
export function displayCommand(command: string): { name: 'PowerShell' | 'Bash'; command: string } {
  const c = command.trim()
  const posix = /^(?:\/(?:usr\/)?bin\/)?(?:zsh|bash|sh)\s+-l?c\s+([\s\S]+)$/.exec(c)?.[1]?.trim()
  if (posix !== undefined) {
    const q = /^(['"])([\s\S]*)\1$/.exec(posix)
    if (!q) return { name: 'Bash', command: posix }
    return { name: 'Bash', command: q[1] === "'" ? q[2]!.replace(/'\\''/g, "'") : q[2]!.replace(/\\(["\\$`])/g, '$1') }
  }
  // powershell или pwsh: путь в кавычках или без, любые ключи перед -Command / -c, тело в кавычках или без
  const exe = /^"?(?:[^"\s]*[\\/]|[A-Za-z]:[^"]*[\\/])?(?:powershell|pwsh)(?:\.exe)?"?(?=\s|$)/i.exec(c)
  if (!exe) return { name: 'Bash', command }
  const rest = c.slice(exe[0].length)
  const body = /(?:^|\s)-(?:Command|c)\s+([\s\S]*)$/i.exec(rest)?.[1]?.trim()
  if (body === undefined) return { name: 'PowerShell', command: rest.trim() }
  const q = /^(['"])([\s\S]*)\1$/.exec(body)
  if (!q) return { name: 'PowerShell', command: body }
  return { name: 'PowerShell', command: q[1] === "'" ? q[2]!.replace(/''/g, "'") : q[2]!.replace(/\\"/g, '"') }
}

/** Лимиты подписки Codex (окно 5 ч и неделя) → снимок для строки состояния. */
export function codexLimits(r: CodexRateLimits, now = Date.now()): LimitsSnapshot {
  const win = (w?: CodexRateLimitWindow | null) => (w ? { utilization: Math.max(0, Math.min(1, w.usedPercent / 100)), ...(w.resetsAt ? { resetsAt: w.resetsAt * 1000 } : {}) } : undefined)
  const five = win(r.primary)
  const week = win(r.secondary)
  return { source: 'codex', ...(five ? { fiveHour: five } : {}), ...(week ? { sevenDay: week } : {}), fetchedAt: now }
}

/** Песочница и подтверждения Codex для режима разрешений приложения. */
export function codexPolicy(mode: PermissionModeId | undefined, cwd: string): {
  approvalPolicy: 'on-request' | 'never'
  approvalsReviewer: 'user' | 'auto_review'
  sandbox: 'read-only' | 'workspace-write' | 'danger-full-access'
  sandboxPolicy: Record<string, unknown>
} {
  const read = { type: 'readOnly', networkAccess: false }
  const write = { type: 'workspaceWrite', writableRoots: [cwd], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false }
  switch (mode) {
    case 'acceptEdits':
      return { approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: 'workspace-write', sandboxPolicy: write }
    case 'auto':
      // «Авто» — автопроверка подтверждений самого Codex (auto_review): риск оценивает его модель
      return { approvalPolicy: 'on-request', approvalsReviewer: 'auto_review', sandbox: 'workspace-write', sandboxPolicy: write }
    case 'dontAsk':
      return { approvalPolicy: 'never', approvalsReviewer: 'user', sandbox: 'read-only', sandboxPolicy: read }
    case 'bypassPermissions':
      return { approvalPolicy: 'never', approvalsReviewer: 'user', sandbox: 'danger-full-access', sandboxPolicy: { type: 'dangerFullAccess' } }
    default:
      // «Спрашивать» (и «Планирование», которого у Codex нет): только чтение, о записи — вопрос
      return { approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: 'read-only', sandboxPolicy: read }
  }
}

const OUTPUT_LIMIT = 30_000

function cut(text: string): { text: string; truncated?: boolean } {
  return text.length > OUTPUT_LIMIT ? { text: text.slice(-OUTPUT_LIMIT), truncated: true } : { text }
}

function mcpText(item: CodexItem): string {
  if (item.error?.message) return item.error.message
  return (item.result?.content ?? [])
    .map((c) => c.text ?? '')
    .filter(Boolean)
    .join('\n')
}

/** Код ошибки ленты по тексту ошибки Codex. */
export function codexErrorCode(message: string): ErrorCode {
  if (/usage limit|rate limit|too many requests|429/i.test(message)) return 'RATE_LIMITED'
  if (/unauthori[sz]ed|401|sign in|login|token.*expired|refresh token/i.test(message)) return 'AUTH_EXPIRED'
  if (/proxy|ECONNREFUSED|ENOTFOUND|network|routing discovery|timed out|connection/i.test(message)) return 'PROXY_UNREACHABLE'
  return 'INTERNAL'
}

/** Состояние одного соединения: вывод команд по элементам. */
export class CodexMapper {
  private output = new Map<string, string>()

  /** Уведомление сервера → события ленты (turn/* и thread/started разбирает сессия). */
  map(method: string, params: Record<string, any>): AgentEvent[] {
    switch (method) {
      case 'item/started':
        return this.started(params.item as CodexItem)
      case 'item/completed':
        return this.completed(params.item as CodexItem)
      case 'item/agentMessage/delta':
        return [{ type: 'text.delta', messageId: params.itemId, index: 0, text: String(params.delta ?? '') }]
      case 'item/reasoning/summaryTextDelta':
      case 'item/reasoning/textDelta':
        return [{ type: 'thinking.delta', messageId: params.itemId, index: 0, text: String(params.delta ?? '') }]
      case 'item/commandExecution/outputDelta':
        this.output.set(params.itemId, (this.output.get(params.itemId) ?? '') + String(params.delta ?? ''))
        return []
      case 'turn/plan/updated': {
        const items: TodoItem[] = (params.plan ?? []).map((s: { step: string; status: string }) => ({
          content: s.step,
          status: s.status === 'inProgress' ? 'in_progress' : s.status === 'completed' ? 'completed' : 'pending',
        }))
        return [{ type: 'todos.updated', items }]
      }
      case 'thread/tokenUsage/updated': {
        const u = params.tokenUsage
        if (!u) return []
        const ev: AgentEvent[] = [
          {
            type: 'usage.updated',
            usage: { input: Math.max(0, (u.total.inputTokens ?? 0) - (u.total.cachedInputTokens ?? 0)), output: u.total.outputTokens ?? 0, cacheRead: u.total.cachedInputTokens ?? 0, cacheWrite: u.total.cacheWriteInputTokens ?? 0 },
          },
        ]
        const max = u.modelContextWindow
        const used = u.last?.totalTokens
        if (max && used) ev.push({ type: 'context.updated', usedTokens: used, maxTokens: max, percent: (used / max) * 100 })
        return ev
      }
      case 'account/rateLimits/updated':
        return params.rateLimits ? [{ type: 'limits.updated', snapshot: codexLimits(params.rateLimits) }] : []
      case 'model/rerouted':
        return [{ type: 'notice', level: 'info', text: t('Codex переключил модель: {from} → {to}', { from: params.fromModel ?? '?', to: params.toModel ?? '?' }) }]
      case 'warning':
        return params.message ? [{ type: 'notice', level: 'warning', text: String(params.message) }] : []
      case 'error': {
        const message = String(params.error?.message ?? params.message ?? t('Ошибка Codex'))
        // повтор Codex делает сам — это не поломка хода
        if (params.willRetry) return [{ type: 'notice', level: 'info', text: t('Codex повторяет запрос: {error}', { error: message }) }]
        return [{ type: 'error', code: codexErrorCode(message), message, retryable: true }]
      }
      default:
        return []
    }
  }

  private started(item: CodexItem): AgentEvent[] {
    switch (item.type) {
      case 'agentMessage':
      case 'reasoning':
        return [{ type: 'message.started', messageId: item.id }]
      case 'commandExecution': {
        const c = displayCommand(item.command ?? '')
        return [
          { type: 'tool.started', toolUseId: item.id, name: c.name, kind: 'shell' },
          { type: 'tool.input', toolUseId: item.id, name: c.name, input: { command: c.command, cwd: item.cwd }, partial: false },
        ]
      }
      case 'fileChange':
        return (item.changes ?? []).flatMap((ch, i): AgentEvent[] => [
          { type: 'tool.started', toolUseId: `${item.id}#${i}`, name: 'ApplyPatch', kind: 'edit' },
          { type: 'tool.input', toolUseId: `${item.id}#${i}`, name: 'ApplyPatch', input: { file_path: ch.path, change: ch.kind.type, move_path: ch.kind.move_path ?? undefined, diff: ch.diff }, partial: false },
        ])
      case 'mcpToolCall': {
        const name = `mcp__${item.server}__${item.tool}`
        return [
          { type: 'tool.started', toolUseId: item.id, name, kind: 'mcp' },
          { type: 'tool.input', toolUseId: item.id, name, input: item.arguments ?? {}, partial: false },
        ]
      }
      case 'webSearch':
        return [
          { type: 'tool.started', toolUseId: item.id, name: 'WebSearch', kind: 'web' },
          { type: 'tool.input', toolUseId: item.id, name: 'WebSearch', input: { query: item.query ?? '' }, partial: false },
        ]
      default:
        return []
    }
  }

  private completed(item: CodexItem): AgentEvent[] {
    switch (item.type) {
      case 'agentMessage':
        return [{ type: 'text.final', messageId: item.id, index: 0, text: item.text ?? '' }]
      case 'reasoning': {
        const text = [...(item.summary ?? []), ...(item.summary?.length ? [] : (item.content ?? []))].join('\n\n')
        return text ? [{ type: 'thinking.final', messageId: item.id, index: 0, text }] : []
      }
      case 'commandExecution': {
        const out = item.aggregatedOutput ?? this.output.get(item.id) ?? ''
        this.output.delete(item.id)
        const declined = item.status === 'declined'
        const ok = item.status === 'completed' && (item.exitCode ?? 0) === 0
        return [{ type: 'tool.result', toolUseId: item.id, ok, ...cut(declined && !out ? t('Отклонено') : out) }]
      }
      case 'fileChange':
        return (item.changes ?? []).flatMap((ch, i): AgentEvent[] => [
          { type: 'tool.input', toolUseId: `${item.id}#${i}`, name: 'ApplyPatch', input: { file_path: ch.path, change: ch.kind.type, move_path: ch.kind.move_path ?? undefined, diff: ch.diff }, partial: false },
          { type: 'tool.result', toolUseId: `${item.id}#${i}`, ok: item.status === 'completed', ...(item.status === 'declined' ? { text: t('Отклонено') } : item.status === 'failed' ? { text: t('Правка не применилась') } : {}) },
        ])
      case 'mcpToolCall':
        return [{ type: 'tool.result', toolUseId: item.id, ok: item.status === 'completed', ...cut(mcpText(item)) }]
      case 'webSearch':
        return [{ type: 'tool.result', toolUseId: item.id, ok: true }]
      case 'contextCompaction':
        return [{ type: 'compacted', trigger: 'auto' }]
      default:
        return []
    }
  }
}

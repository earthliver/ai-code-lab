import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AgentEvent, Effort, InteractionResponse, PermissionModeId, StopReason, TokenUsage, UserTurnInput } from '@efpat/shared/agent'
import { t } from '@efpat/shared/i18n'
import { buildChildEnv } from '../../proc/env'
import type { EngineContext } from '../../context'
import type { ProviderSession } from '../../sessions/types'
import type { TranscriptStore } from '../../transcripts/store'
import { CodexMapper, codexErrorCode, codexLimits, codexPolicy, displayCommand, type CodexRateLimits } from './mapper'
import { startCodex, type CodexRpc, type CodexServerRequest } from './rpc'

export interface CodexSessionOptions {
  cwd: string
  model?: string
  effort?: Effort
  mode?: PermissionModeId
  /** id разговора Codex (thread) для продолжения */
  resume?: string
  /** разговор не записывается в историю Codex (~/.codex/sessions) — для живых проверок */
  ephemeral?: boolean
  /**
   * журнал приложения (как у чатов по API): id = id разговора Codex — чат находится поиском в «Чатах», «Продолжить»
   * поднимает тот же разговор (thread/resume). Нет — журнала нет (тесты, живые проверки)
   */
  transcript?: { store: TranscriptStore; accountId?: string; accountLabel?: string }
}

interface Turn {
  /** id хода в ленте (наш) */
  id: string
  /** id хода у Codex — приходит в ответ на turn/start */
  codex?: string
  startedAt: number
  /** для журнала: ответы, ход рассуждения и расход токенов этого хода */
  text: string[]
  thinking: string[]
  usage?: TokenUsage
}

/** Запрос подтверждения от Codex, ждущий ответа пользователя. */
interface Pending {
  rpcId: number | string
  method: string
}

const STOP: Record<string, StopReason> = { completed: 'end_turn', interrupted: 'interrupted', failed: 'error' }

/**
 * Агент Codex через `codex app-server` (спайк S7): один процесс на вкладку, разговор (thread) Codex — нативный id
 * сессии, его журнал Codex ведёт сам в ~/.codex/sessions (продолжение — thread/resume). Вход — обычный вход
 * пользователя (~/.codex). Режим разрешений → песочница и подтверждения Codex (codexPolicy), применяется со следующего
 * хода; модель и усилие — тоже.
 */
export class CodexSession implements ProviderSession {
  nativeId: string | null
  running = false
  private rpc: CodexRpc | null = null
  private ready: Promise<void> | null = null
  private mapper = new CodexMapper()
  private turn: Turn | null = null
  private queue: { id: string; input: UserTurnInput }[] = []
  private pending = new Map<string, Pending>()
  private closed = false
  private images: string | null = null
  private journal: string | null = null
  private model: string | undefined

  constructor(
    private readonly opts: CodexSessionOptions,
    private readonly ctx: EngineContext,
    private readonly emit: (e: AgentEvent) => void,
  ) {
    this.nativeId = opts.resume ?? null
  }

  get busy(): boolean {
    return this.running
  }

  start(): void {
    if (this.ready || this.closed) return
    this.emit({ type: 'session.state', state: 'starting' })
    const ready = this.boot()
    this.ready = ready
    ready.catch((e: Error & { code?: string }) => {
      // следующее сообщение попробует запустить Codex заново
      if (this.ready === ready) this.ready = null
      if (this.rpc) {
        this.rpc.onExit = undefined
        this.rpc.close()
        this.rpc = null
      }
      this.emit({ type: 'error', code: e.code === 'CLI_NOT_FOUND' ? 'CLI_NOT_FOUND' : codexErrorCode(e.message), message: e.message, retryable: true })
      this.finishTurn('error')
      this.emit({ type: 'session.state', state: 'closed' })
    })
  }

  private async boot(): Promise<void> {
    const exe = this.ctx.codexExe
    if (!exe) throw Object.assign(new Error(t('Codex CLI не найден. Установите его («npm i -g @openai/codex»), войдите («codex login») и нажмите «Проверить»')), { code: 'CLI_NOT_FOUND' })
    const { rpc } = await startCodex({ exe, cwd: this.opts.cwd, env: buildChildEnv({ kind: 'codex', proxy: this.ctx.proxy }), appVersion: this.ctx.appVersion, log: (m) => this.ctx.log('debug', m) })
    if (this.closed) {
      rpc.close()
      return
    }
    // до thread/start: упадёт он — catch в start() закроет процесс сам
    this.rpc = rpc
    rpc.onNotification = (method, params) => this.notified(method, (params ?? {}) as Record<string, any>)
    rpc.onRequest = (r) => this.requested(r)
    rpc.onExit = (message) => this.exited(message)
    const p = codexPolicy(this.opts.mode, this.opts.cwd)
    const common = { cwd: this.opts.cwd, model: this.opts.model || null, approvalPolicy: p.approvalPolicy, approvalsReviewer: p.approvalsReviewer, sandbox: p.sandbox }
    const r = await rpc.call<{ thread: { id: string }; model: string; cwd?: string }>(
      this.nativeId ? 'thread/resume' : 'thread/start',
      this.nativeId ? { threadId: this.nativeId, ...common } : { ...common, ...(this.opts.ephemeral ? { ephemeral: true } : {}) },
    )
    this.nativeId = r.thread.id
    this.model = r.model
    const tr = this.opts.transcript
    if (tr && !this.opts.ephemeral)
      this.journal =
        tr.store.find(r.thread.id, 'codex-chatgpt') ??
        tr.store.create({ id: r.thread.id, provider: 'codex-chatgpt', accountId: tr.accountId, accountLabel: tr.accountLabel, model: r.model, cwd: this.opts.cwd, createdAt: Date.now() })
    this.emit({
      type: 'session.started',
      nativeId: r.thread.id,
      model: r.model,
      cwd: this.opts.cwd,
      mode: this.opts.mode ?? 'default',
      tools: [],
      slashCommands: [],
      skills: [],
      mcp: [],
      engineVersion: 'codex',
    })
    if (!this.running) this.emit({ type: 'session.state', state: 'idle' })
    void rpc.call<{ rateLimits?: CodexRateLimits }>('account/rateLimits/read').then(
      (x) => x.rateLimits && this.emit({ type: 'limits.updated', snapshot: codexLimits(x.rateLimits) }),
      () => undefined,
    )
  }

  send(input: UserTurnInput): string {
    const id = randomUUID()
    const queued = this.running
    this.emit({ type: 'user.message', id, text: input.text, images: input.images?.length, queued })
    if (queued) this.queue.push({ id, input })
    else void this.run(id, input)
    return id
  }

  private async run(id: string, input: UserTurnInput): Promise<void> {
    this.running = true
    this.turn = { id, startedAt: Date.now(), text: [], thinking: [] }
    this.emit({ type: 'turn.started', turnId: id })
    this.emit({ type: 'session.state', state: 'running' })
    try {
      if (!this.ready) this.start()
      // не запустился — об ошибке и конце хода уже сообщил start()
      if (!(await this.ready!.then(() => true, () => false)) || !this.rpc || this.closed) return
      if (this.journal) this.opts.transcript!.store.append(this.journal, { t: 'user', id, ts: Date.now(), text: input.text, images: input.images?.length })
      const p = codexPolicy(this.opts.mode, this.opts.cwd)
      const r = await this.rpc.call<{ turn?: { id: string } }>('turn/start', {
        threadId: this.nativeId,
        input: this.items(input),
        cwd: this.opts.cwd,
        approvalPolicy: p.approvalPolicy,
        approvalsReviewer: p.approvalsReviewer,
        sandboxPolicy: p.sandboxPolicy,
        ...(this.opts.model ? { model: this.opts.model } : {}),
        ...(this.opts.effort ? { effort: this.opts.effort } : {}),
      })
      if (this.turn?.id === id && r.turn?.id) this.turn.codex = r.turn.id
    } catch (e) {
      if (this.turn?.id !== id) return
      this.emit({ type: 'error', code: codexErrorCode((e as Error).message), message: (e as Error).message, retryable: true })
      this.finishTurn('error')
    }
  }

  /** Запрос пользователя → входы Codex: текст (с блоками вывода «!» впереди) и картинки временными файлами. */
  private items(input: UserTurnInput): unknown[] {
    const out: unknown[] = []
    for (const img of input.images ?? []) {
      this.images ??= join(tmpdir(), 'efpat-codex-images', randomUUID())
      mkdirSync(this.images, { recursive: true })
      const ext = img.mediaType.split('/')[1]?.replace('jpeg', 'jpg') ?? 'png'
      const path = join(this.images, `${randomUUID()}.${ext}`)
      writeFileSync(path, Buffer.from(img.data, 'base64'))
      out.push({ type: 'localImage', path })
    }
    const text = [...(input.context ?? []), input.text].join('\n\n')
    out.push({ type: 'text', text, text_elements: [] })
    return out
  }

  private notified(method: string, params: Record<string, any>): void {
    if (method === 'turn/started') {
      if (this.turn && !this.turn.codex) this.turn.codex = params.turn?.id
      return
    }
    if (method === 'turn/completed') {
      const turn = params.turn ?? {}
      if (this.turn && (!this.turn.codex || this.turn.codex === turn.id)) {
        if (turn.status === 'failed' && turn.error?.message) this.emit({ type: 'error', code: codexErrorCode(turn.error.message), message: turn.error.message, retryable: true })
        this.finishTurn(STOP[turn.status] ?? 'end_turn')
      }
      return
    }
    if (method === 'serverRequest/resolved') return
    for (const e of this.mapper.map(method, params)) {
      if (this.turn) {
        if (e.type === 'text.final' && e.text) this.turn.text.push(e.text)
        else if (e.type === 'thinking.final' && e.text) this.turn.thinking.push(e.text)
        else if (e.type === 'usage.updated') this.turn.usage = e.usage
      }
      this.emit(e)
    }
  }

  private finishTurn(stop: StopReason): void {
    const turn = this.turn
    this.turn = null
    this.cancelPending(stop === 'interrupted' ? t('Прервано') : t('Ход завершён'))
    if (turn && this.journal)
      this.opts.transcript!.store.append(this.journal, {
        t: 'assistant',
        id: randomUUID(),
        ts: Date.now(),
        model: this.opts.model || this.model,
        text: turn.text.join('\n\n'),
        thinking: turn.thinking.join('\n\n') || undefined,
        stop,
        usage: turn.usage,
      })
    if (turn) this.emit({ type: 'turn.completed', turnId: turn.id, stop, durationMs: Date.now() - turn.startedAt })
    this.running = false
    const next = this.queue.shift()
    if (next && !this.closed) void this.run(next.id, next.input)
    else if (!this.closed) this.emit({ type: 'session.state', state: 'idle' })
  }

  /** Запросы Codex: подтверждения команд и правок → карточка разрешения; остальное (вопросы MCP и пр.) — отказ. */
  private requested(r: CodexServerRequest): void {
    const p = (r.params ?? {}) as Record<string, any>
    const requestId = `codex-${r.id}`
    if (r.method === 'item/commandExecution/requestApproval') {
      const c = displayCommand(String(p.command ?? ''))
      this.pending.set(requestId, { rpcId: r.id, method: r.method })
      this.emit({
        type: 'interaction.requested',
        request: {
          kind: 'permission',
          requestId,
          toolUseId: String(p.itemId ?? ''),
          toolName: c.name,
          input: { command: c.command, cwd: p.cwd },
          title: t('Codex просит выполнить команду'),
          description: p.reason ?? undefined,
          canRemember: false,
        },
      })
      this.emit({ type: 'session.state', state: 'requires_action' })
      return
    }
    if (r.method === 'item/fileChange/requestApproval' || r.method === 'item/permissions/requestApproval') {
      this.pending.set(requestId, { rpcId: r.id, method: r.method })
      const files = r.method === 'item/fileChange/requestApproval'
      this.emit({
        type: 'interaction.requested',
        request: {
          kind: 'permission',
          requestId,
          toolUseId: String(p.itemId ?? ''),
          toolName: files ? 'ApplyPatch' : 'Permissions',
          input: files ? { reason: p.reason ?? undefined, grantRoot: p.grantRoot ?? undefined } : p,
          title: files ? t('Codex просит изменить файлы') : t('Codex просит дополнительные права'),
          description: p.reason ?? undefined,
          canRemember: false,
        },
      })
      this.emit({ type: 'session.state', state: 'requires_action' })
      return
    }
    // вопросы пользователю (requestUserInput), запросы MCP-серверов и прочее — пока не поддержаны: отказ, ход идёт дальше
    this.rpc?.respondError(r.id, -32601, 'not supported by AI Code Lab')
  }

  respond(requestId: string, response: InteractionResponse): void {
    const p = this.pending.get(requestId)
    if (!p || response.kind !== 'permission') return
    this.pending.delete(requestId)
    const decision = response.decision === 'deny' ? 'decline' : response.decision === 'once' ? 'accept' : 'acceptForSession'
    if (p.method === 'item/permissions/requestApproval') this.rpc?.respond(p.rpcId, { decision: decision === 'decline' ? 'decline' : 'accept' })
    else this.rpc?.respond(p.rpcId, { decision })
    const summary = response.decision === 'deny' ? t('Запрещено') : response.decision === 'once' ? t('Разрешено') : t('Разрешено до конца сессии')
    this.emit({ type: 'interaction.resolved', requestId, outcome: 'answered', summary })
    if (this.running && !this.pending.size) this.emit({ type: 'session.state', state: 'running' })
  }

  private cancelPending(reason: string): void {
    for (const [requestId, p] of this.pending) {
      this.rpc?.respond(p.rpcId, { decision: 'cancel' })
      this.emit({ type: 'interaction.resolved', requestId, outcome: 'cancelled', summary: reason })
    }
    this.pending.clear()
  }

  async interrupt(): Promise<void> {
    this.queue = []
    this.cancelPending(t('Прервано'))
    const turn = this.turn
    if (!turn || !this.rpc || !this.nativeId) return
    try {
      await this.rpc.call('turn/interrupt', { threadId: this.nativeId, turnId: turn.codex ?? '' }, 15_000)
    } catch (e) {
      this.ctx.log('warn', `codex interrupt: ${(e as Error).message}`)
      if (this.turn === turn) this.finishTurn('interrupted')
    }
  }

  async setMode(mode: PermissionModeId): Promise<void> {
    this.opts.mode = mode
    this.emit({ type: 'mode.changed', mode })
  }

  async setModel(model: string): Promise<void> {
    this.opts.model = model
  }

  setEffort(effort: Effort | undefined): void {
    this.opts.effort = effort
  }

  private exited(message: string): void {
    if (this.closed) return
    this.closed = true
    this.rpc = null
    this.emit({ type: 'error', code: 'CLI_CRASHED', message, retryable: true })
    this.finishTurn('error')
    this.emit({ type: 'session.state', state: 'closed' })
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.cancelPending(t('Сессия закрыта'))
    this.rpc?.close()
    this.rpc = null
    if (this.images) rmSync(this.images, { recursive: true, force: true })
  }
}

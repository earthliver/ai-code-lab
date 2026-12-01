import { randomUUID } from 'node:crypto'
import { query, type CanUseTool, type PermissionResult, type PermissionUpdate, type Query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk'
import type {
  AgentEvent,
  Effort,
  InteractionRequest,
  InteractionResponse,
  ModelChoice,
  PermissionModeId,
  Question,
  RewindResult,
  UserTurnInput,
} from '@efpat/shared/agent'
import { redactSecrets } from '@efpat/shared'
import { t } from '@efpat/shared/i18n'
import { buildChildEnv } from '../../proc/env'
import { spawnHidden } from '../../proc/spawn'
import type { EngineContext } from '../../context'
import { neutralRouteEnv } from '../../guard'
import { ClaudeMapper, errorCode, errorText, mapCommands, sessionTitle } from './mapper'
import { describeUpdates, isBroadUpdate } from './permissionRules'
import { folderSettings } from './sessionOptions'

export interface ClaudeSessionOptions {
  cwd: string
  model?: string
  effort?: Effort
  mode?: PermissionModeId
  resume?: string
  forkSession?: boolean
  resumeAt?: string
  apiKey?: string
  configDir?: string
  /** доверена ли рабочая папка: нет — настройки проекта (хуки, серверы .mcp.json, project/local env и allow-правила) не грузим (F3) */
  trusted?: boolean
  /** своя инструкция чата: дописывается к системному промпту Claude Code (смена — перезапуск процесса) */
  appendPrompt?: string
  /**
   * маршрут к модели в слой settings.env и в окружение процесса: Kimi Code (адрес и модели Kimi);
   * без маршрута — только neutralRouteEnv
   */
  routeEnv?: Record<string, string>
}

/** Очередь сообщений пользователя для потокового ввода SDK. */
class InputQueue implements AsyncIterable<SDKUserMessage> {
  private items: SDKUserMessage[] = []
  private waiter: ((v: IteratorResult<SDKUserMessage>) => void) | null = null
  private done = false
  push(msg: SDKUserMessage): void {
    if (this.done) return
    if (this.waiter) {
      const w = this.waiter
      this.waiter = null
      w({ value: msg, done: false })
    } else this.items.push(msg)
  }
  end(): void {
    this.done = true
    if (this.waiter) this.waiter({ value: undefined as never, done: true })
    this.waiter = null
  }
  [Symbol.asyncIterator](): AsyncIterator<SDKUserMessage> {
    return {
      next: () => {
        const item = this.items.shift()
        if (item) return Promise.resolve({ value: item, done: false })
        if (this.done) return Promise.resolve({ value: undefined as never, done: true })
        return new Promise((r) => (this.waiter = r))
      },
    }
  }
}

interface Pending {
  request: InteractionRequest
  resolve: (r: InteractionResponse | null) => void
}

const SUMMARY: Record<string, string> = {
  once: t('Разрешено один раз'),
  session: t('Разрешено до конца сессии'),
  always: t('Разрешено всегда'),
  deny: t('Отклонено'),
}

/**
 * Одна вкладка чата = один долгоживущий процесс Claude Code (Agent SDK, потоковый ввод).
 * Вход — ваш вход в Claude Code (подписка); сессия пишется в обычный ~/.claude/projects.
 */
export class ClaudeSession {
  nativeId: string | null
  private q: Query | null = null
  private input = new InputQueue()
  private mapper = new ClaudeMapper()
  private pending = new Map<string, Pending>()
  private turns: string[] = []
  private closed = false
  private modelsCache: ModelChoice[] | null = null
  running = false

  constructor(
    private opts: ClaudeSessionOptions,
    private readonly ctx: EngineContext,
    private readonly emit: (e: AgentEvent) => void,
  ) {
    this.nativeId = opts.resume ?? null
  }

  /** Процесс занят: наш ход, ход, начатый самим Claude Code (отчёт субагента), или фоновые задачи — не усыплять. */
  get busy(): boolean {
    return this.running || this.mapper.busy
  }

  start(): void {
    const env = buildChildEnv({
      kind: this.opts.apiKey ? 'claude-api' : 'claude-subscription',
      proxy: this.ctx.proxy,
      apiKey: this.opts.apiKey,
      home: this.opts.configDir,
      appVersion: this.ctx.appVersion,
    })
    if (this.opts.routeEnv) Object.assign(env, this.opts.routeEnv)
    this.emit({ type: 'session.state', state: 'starting' })
    // недоверенная папка: грузим только user-настройки (без project/local хуков, allow-правил, env), серверы из
    // .mcp.json папки выключены поимённо, пользовательские MCP остаются (folderSettings). Маршрут к API гасим всегда —
    // слой settings.env сильнее project/local, поэтому .claude/settings.json папки не уведёт запросы на чужой адрес (F3).
    const trusted = this.opts.trusted !== false
    if (!trusted) this.ctx.log('info', `папка не доверена — настройки проекта Claude Code не загружаются: ${this.opts.cwd}`)
    // settings.env задаём всегда: гашение маршрутных переменных, поверх — маршрут Kimi, если он есть
    const folder = folderSettings({ trusted, cwd: this.opts.cwd, envLayer: { ...neutralRouteEnv(), ...this.opts.routeEnv } })
    this.q = query({
      prompt: this.input,
      options: {
        cwd: this.opts.cwd,
        model: this.opts.model,
        effort: this.opts.effort,
        permissionMode: this.opts.mode ?? 'default',
        resume: this.opts.resume,
        forkSession: this.opts.forkSession,
        resumeSessionAt: this.opts.resumeAt,
        settingSources: folder.settingSources,
        systemPrompt: { type: 'preset', preset: 'claude_code', ...(this.opts.appendPrompt?.trim() ? { append: this.opts.appendPrompt.trim() } : {}) },
        thinking: { type: 'adaptive', display: 'summarized' },
        includePartialMessages: true,
        enableFileCheckpointing: true,
        toolConfig: { askUserQuestion: { previewFormat: 'markdown' } },
        canUseTool: this.canUseTool,
        env,
        settings: folder.settings,
        pathToClaudeCodeExecutable: this.ctx.claudeExe,
        spawnClaudeCodeProcess: (o) =>
          spawnHidden({ ...o, onStderr: (s) => this.ctx.log('debug', `[claude] ${redactSecrets(s).trimEnd()}`) }) as never,
        stderr: (s) => this.ctx.log('debug', `[claude] ${redactSecrets(s).trimEnd()}`),
      },
    })
    void this.loop()
    // init (с id сессии) приходит только после первого сообщения; рукопожатие initialize — сразу,
    // по нему вкладка показывает «Готов», а списки моделей и команд «/» появляются до первого хода
    void this.q
      .initializationResult()
      .then((r) => {
        if (this.closed) return
        if (r.commands?.length) this.emit({ type: 'commands.updated', commands: mapCommands(r.commands) })
        if (!this.running) this.emit({ type: 'session.state', state: 'idle' })
        void this.loadModels()
        // заполненность контекста — сразу (у продолжаемой сессии это её история), а не только после первого хода
        void this.refreshContext()
      })
      .catch(() => undefined)
  }

  private async loop(): Promise<void> {
    const q = this.q!
    try {
      for await (const m of q) {
        for (const e of this.mapper.map(m as never)) {
          if (e.type === 'session.started') {
            this.nativeId = e.nativeId
            void this.loadModels()
          }
          if (e.type === 'turn.completed') {
            e.turnId = this.turns.shift() ?? ''
            this.running = this.turns.length > 0
            this.emit(e)
            if (this.turns[0]) this.emit({ type: 'turn.started', turnId: this.turns[0] })
            void this.refreshContext()
            continue
          }
          this.emit(e)
        }
      }
      if (!this.closed) this.emit({ type: 'session.state', state: 'closed' })
    } catch (err) {
      if (this.closed) return
      const msg = redactSecrets((err as Error).message ?? String(err))
      this.ctx.log('warn', `сессия Claude завершилась с ошибкой: ${msg}`)
      this.emit({ type: 'error', code: errorCode(msg), message: errorText(msg), retryable: true })
      this.emit({ type: 'session.state', state: 'closed' })
    } finally {
      this.running = false
      this.denyAllPending(t('Сессия закрыта'))
    }
  }

  private async refreshContext(): Promise<void> {
    try {
      const cu = (await this.q?.getContextUsage()) as { totalTokens?: number; maxTokens?: number; percentage?: number; model?: string } | undefined
      if (cu?.totalTokens !== undefined && cu.maxTokens)
        this.emit({ type: 'context.updated', usedTokens: cu.totalTokens, maxTokens: cu.maxTokens, percent: cu.percentage ?? (cu.totalTokens / cu.maxTokens) * 100, model: cu.model })
    } catch {
      // не критично
    }
  }

  private async loadModels(): Promise<void> {
    if (this.modelsCache) return
    try {
      const list = await this.q!.supportedModels()
      this.modelsCache = list.map((m) => ({
        value: m.value,
        displayName: m.displayName,
        description: m.description,
        efforts: m.supportedEffortLevels,
        supportsAuto: m.supportsAutoMode,
      }))
      this.ctx.onModels?.(this.modelsCache)
    } catch {
      // список моделей — удобство, не обязательность
    }
  }

  models(): ModelChoice[] | null {
    return this.modelsCache
  }

  send(input: UserTurnInput): string {
    if (!this.q) this.start()
    const turnId = randomUUID()
    // вывод команд «!» — отдельными блоками впереди, как пишет CLI: история узнаёт их по тегам в начале блока
    const content: SDKUserMessage['message']['content'] =
      input.images?.length || input.context?.length
        ? [
            ...(input.context ?? []).map((text) => ({ type: 'text' as const, text })),
            ...(input.images ?? []).map((img) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: img.mediaType as 'image/png', data: img.data } })),
            { type: 'text' as const, text: input.text },
          ]
        : input.text
    const queued = this.running
    this.turns.push(turnId)
    this.running = true
    this.emit({ type: 'user.message', id: turnId, text: input.text, images: input.images?.length, queued })
    if (!queued) this.emit({ type: 'turn.started', turnId })
    this.input.push({ type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, uuid: turnId } as SDKUserMessage)
    this.requestTitle(input.text)
    return turnId
  }

  /** заголовок уже есть (придуман или был у сессии); попыток — как у расширения VS Code: первая и ещё две */
  private titled = false
  private titleRequests = 0

  /**
   * Заголовок сессии — как в расширении Claude Code для VS Code (`requestGeneratedTitle`): с сообщением, пока заголовка
   * нет, CLI просят `generate_session_title` с текстом сообщения и persist — он придумывает короткое название (или
   * возвращает уже записанное у продолжаемой сессии) и пишет его в журнал строкой `ai-title`. Команды «/…» не в счёт.
   */
  private requestTitle(text: string): void {
    if (this.titled || this.titleRequests >= 3 || !text.trim() || text.trimStart().startsWith('/')) return
    this.titleRequests++
    const q = this.q as (Query & { generateSessionTitle?: (d: string, o: { persist: boolean }) => Promise<string | null> }) | null
    if (!q?.generateSessionTitle) return
    void (async () => {
      await q.initializationResult()
      const title = sessionTitle(await q.generateSessionTitle!(text.slice(0, 4000), { persist: true }))
      if (!title || this.titled) return
      this.titled = true
      this.emit({ type: 'session.title', title })
    })().catch((e: Error) => this.ctx.log('warn', `заголовок сессии не получен: ${e.message}`))
  }

  /**
   * Откат файлов к состоянию до сообщения пользователя: id сообщения — наш uuid из send() (он же id запроса в ленте)
   * или uuid записи журнала. Работает и после засыпания: процесс поднимается с resume, сообщений не шлёт (проба
   * scripts/spikes/rewind, 10.11.2026). Откатывает только правки инструментов правки самого агента.
   */
  async rewindFiles(messageId: string, dryRun: boolean): Promise<RewindResult> {
    if (!this.q) this.start()
    const q = this.q!
    await q.initializationResult()
    const r = await q.rewindFiles(messageId, { dryRun })
    return { canRewind: r.canRewind, error: r.error, files: r.filesChanged, insertions: r.insertions, deletions: r.deletions, skippedLinks: r.skippedLinks }
  }

  async interrupt(): Promise<void> {
    this.mapper.interrupted = true
    this.denyAllPending(t('Остановлено пользователем'), true)
    try {
      await this.q?.interrupt()
    } catch (e) {
      this.ctx.log('warn', `interrupt: ${(e as Error).message}`)
    }
  }

  async setMode(mode: PermissionModeId): Promise<void> {
    this.opts.mode = mode
    await this.q?.setPermissionMode(mode)
    this.emit({ type: 'mode.changed', mode })
  }

  async setModel(model: string): Promise<void> {
    this.opts.model = model
    await this.q?.setModel(model)
  }

  respond(requestId: string, response: InteractionResponse): void {
    const p = this.pending.get(requestId)
    if (!p) return
    this.pending.delete(requestId)
    p.resolve(response)
  }

  close(): void {
    this.closed = true
    this.denyAllPending(t('Сессия закрыта'))
    this.input.end()
    try {
      this.q?.close()
    } catch {
      // уже закрыт
    }
    this.q = null
  }

  private denyAllPending(reason: string, interrupt = false): void {
    for (const [id, p] of this.pending) {
      p.resolve(null)
      this.emit({ type: 'interaction.resolved', requestId: id, outcome: 'cancelled', summary: interrupt ? t('Прервано') : reason })
    }
    this.pending.clear()
  }

  private ask(request: InteractionRequest, signal: AbortSignal): Promise<InteractionResponse | null> {
    return new Promise((resolve) => {
      this.pending.set(request.requestId, { request, resolve })
      this.emit({ type: 'interaction.requested', request })
      signal.addEventListener(
        'abort',
        () => {
          if (!this.pending.has(request.requestId)) return
          this.pending.delete(request.requestId)
          this.emit({ type: 'interaction.resolved', requestId: request.requestId, outcome: 'cancelled' })
          resolve(null)
        },
        { once: true },
      )
    })
  }

  private canUseTool: CanUseTool = async (toolName, input, o) => {
    const requestId = o.requestId ?? randomUUID()
    if (toolName === 'AskUserQuestion') {
      const questions = (input.questions ?? []) as Question[]
      const r = await this.ask({ kind: 'question', requestId, toolUseId: o.toolUseID, questions }, o.signal)
      if (!r || r.kind !== 'question') return { behavior: 'deny', message: t('Пользователь не ответил на вопрос'), interrupt: true }
      const answers: Record<string, string> = {}
      for (const [q, a] of Object.entries(r.answers)) answers[q] = Array.isArray(a) ? a.join(', ') : a
      const annotations = r.notes ? Object.fromEntries(Object.entries(r.notes).map(([q, notes]) => [q, { notes }])) : undefined
      this.emit({ type: 'interaction.resolved', requestId, outcome: 'answered', summary: Object.values(answers).join('; ') })
      return { behavior: 'allow', updatedInput: { ...input, answers, ...(annotations ? { annotations } : {}) } }
    }
    if (toolName === 'ExitPlanMode') {
      const markdown = String(input.plan ?? '')
      const filePath = typeof input.planFilePath === 'string' ? input.planFilePath : undefined
      const r = await this.ask({ kind: 'plan', requestId, toolUseId: o.toolUseID, markdown, filePath, nextModes: ['acceptEdits', 'default', 'auto'] }, o.signal)
      if (!r || r.kind !== 'plan') return { behavior: 'deny', message: t('План не одобрен'), interrupt: true }
      if (r.decision === 'revise') {
        this.emit({ type: 'interaction.resolved', requestId, outcome: 'answered', summary: t('Отправлено на доработку') })
        return { behavior: 'deny', message: t('Пользователь просит доработать план: {feedback}', { feedback: r.feedback }) }
      }
      this.opts.mode = r.nextMode
      this.emit({ type: 'mode.changed', mode: r.nextMode })
      this.emit({ type: 'interaction.resolved', requestId, outcome: 'answered', summary: t('План одобрен, режим «{mode}»', { mode: MODE_LABEL[r.nextMode] ?? r.nextMode }) })
      return {
        behavior: 'allow',
        updatedInput: input,
        updatedPermissions: [{ type: 'setMode', mode: r.nextMode, destination: 'session' } as PermissionUpdate],
      }
    }
    const suggestions = o.suggestions ?? []
    const r = await this.ask(
      {
        kind: 'permission',
        requestId,
        toolUseId: o.toolUseID,
        toolName,
        input,
        title: o.title,
        description: o.description ?? o.decisionReason,
        blockedPath: o.blockedPath,
        // «Всегда» — только с видимым списком правил и без слишком широких (вся оболочка, все файлы)
        canRemember: !o.suppressAlwaysAllowRule && suggestions.length > 0 && !suggestions.some(isBroadUpdate),
        remember: suggestions.length ? describeUpdates(suggestions) : undefined,
        defaultToNo: o.defaultToNo,
      },
      o.signal,
    )
    if (!r || r.kind !== 'permission') return { behavior: 'deny', message: t('Нет ответа пользователя'), interrupt: true }
    this.emit({ type: 'interaction.resolved', requestId, outcome: 'answered', summary: SUMMARY[r.decision] })
    let result: PermissionResult
    if (r.decision === 'deny') result = { behavior: 'deny', message: r.message?.trim() || t('Пользователь отклонил это действие') }
    else if (r.decision === 'once') result = { behavior: 'allow', updatedInput: input }
    else if (r.decision === 'session')
      result = { behavior: 'allow', updatedInput: input, updatedPermissions: suggestions.map((s) => ({ ...s, destination: 'session' }) as PermissionUpdate) }
    else if (suggestions.some(isBroadUpdate)) result = { behavior: 'allow', updatedInput: input }
    else result = { behavior: 'allow', updatedInput: input, updatedPermissions: suggestions }
    return result
  }
}

export const MODE_LABEL: Record<string, string> = {
  default: t('Спрашивать'),
  acceptEdits: t('Принимать правки'),
  plan: t('Планирование'),
  auto: t('Авто'),
  dontAsk: t('Не спрашивать (запрещать)'),
  bypassPermissions: t('Без проверок'),
}

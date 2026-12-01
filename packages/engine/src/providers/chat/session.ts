import { randomUUID } from 'node:crypto'
import type { AgentEvent, ContentImage, Effort, InteractionResponse, PermissionModeId, ProviderKind, StopReason, TokenUsage, UserTurnInput } from '@efpat/shared/agent'
import { redactSecrets } from '@efpat/shared'
import { t } from '@efpat/shared/i18n'
import type { ProviderSession } from '../../sessions/types'
import { TranscriptStore, type TranscriptLine } from '../../transcripts/store'
import type { ChatBackend, ChatMessage } from './types'

export interface ChatSessionOptions {
  provider: ProviderKind
  accountId?: string
  accountLabel?: string
  model: string
  effort?: Effort
  cwd: string
  /** продолжить журнал */
  resume?: string
  /** форк журнала: копия истории до реплики at (включительно) */
  fork?: { id: string; at?: string }
  system?: string
  /** показать прошлую историю в ленте (окно открывает вкладку заново) */
  replay?: boolean
}

interface Pending {
  turnId: string
  input: UserTurnInput
}

/** Сколько истории отдавать провайдеру: последние реплики, не больше ~400 тыс. символов. */
const HISTORY_CHARS = 400_000
/** Переполненное окно сдвигается рывком до этой доли лимита — несколько следующих ходов идут с тем же началом. */
const HISTORY_REFILL = 0.75

/**
 * Чат с провайдером без своей памяти (Anthropic API, OpenAI, локальные модели, Grok):
 * история хранится в журнале приложения и уходит целиком на каждый ход. События — те же,
 * что у Claude Code, поэтому лента, строка состояния и поиск работают одинаково.
 */
export class ChatSession implements ProviderSession {
  nativeId: string
  private history: (ChatMessage & { id: string })[] = []
  /** первая реплика истории, которая уходит провайдеру */
  private historyStart = 0
  private path: string | null = null
  private queue: Pending[] = []
  private abort: AbortController | null = null
  private closed = false
  private costTotal = 0
  private usageTotal: TokenUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  private _running = false

  constructor(
    private opts: ChatSessionOptions,
    private readonly backend: ChatBackend,
    private readonly store: TranscriptStore,
    private readonly emit: (e: AgentEvent) => void,
    private readonly log: (level: 'warn' | 'info', msg: string) => void = () => undefined,
  ) {
    this.nativeId = opts.resume ?? randomUUID()
  }

  get running(): boolean {
    return this._running
  }

  start(): void {
    let replay: TranscriptLine[] = []
    if (this.opts.resume) {
      const saved = this.store.load(this.opts.resume, this.opts.provider)
      if (saved) {
        this.path = saved.path
        replay = saved.lines
      }
    } else if (this.opts.fork) {
      const saved = this.store.load(this.opts.fork.id, this.opts.provider)
      if (saved) {
        const at = this.opts.fork.at
        const cut = at ? saved.lines.findIndex((l) => l.t !== 'title' && l.id === at) : -1
        replay = (cut >= 0 ? saved.lines.slice(0, cut + 1) : saved.lines).filter((l) => l.t !== 'title')
        // форк получает свой журнал с копией истории — дальше ветки независимы
        this.path = this.store.create({
          id: this.nativeId,
          provider: this.opts.provider,
          accountId: this.opts.accountId,
          accountLabel: this.opts.accountLabel,
          model: this.opts.model,
          cwd: this.opts.cwd,
          createdAt: Date.now(),
          forkOf: this.opts.fork,
        })
        for (const l of replay) this.store.append(this.path, l)
      }
    }
    this.emit({ type: 'session.started', nativeId: this.nativeId, model: this.opts.model, cwd: this.opts.cwd, tools: [], slashCommands: [], skills: [], mcp: [] })
    // прошлый разговор — в ленту: у провайдера своей памяти нет, а пользователю нужно видеть контекст
    const show = this.opts.replay !== false
    for (const l of replay) {
      if (l.t === 'user') {
        this.history.push({ id: l.id, role: 'user', text: l.text })
        if (show) this.emit({ type: 'user.message', id: l.id, text: l.text, images: l.images })
      } else if (l.t === 'assistant') {
        if (l.text) this.history.push({ id: l.id, role: 'assistant', text: l.text })
        if (show && l.thinking) this.emit({ type: 'thinking.final', messageId: l.id, index: 0, text: l.thinking })
        if (show && l.text) this.emit({ type: 'text.final', messageId: l.id, index: 1, text: l.text })
      }
    }
    if (show && replay.length) this.emit({ type: 'notice', level: 'info', text: t('Продолжение чата: модель получит эту историю вместе со следующим сообщением.') })
    this.emit({ type: 'session.state', state: 'idle' })
  }

  send(input: UserTurnInput): string {
    const turnId = randomUUID()
    const queued = this._running
    this.emit({ type: 'user.message', id: turnId, text: input.text, images: input.images?.length, queued })
    this.queue.push({ turnId, input })
    if (!queued) void this.drain()
    return turnId
  }

  private ensureFile(): string {
    if (!this.path)
      this.path = this.store.create({
        id: this.nativeId,
        provider: this.opts.provider,
        accountId: this.opts.accountId,
        accountLabel: this.opts.accountLabel,
        model: this.opts.model,
        cwd: this.opts.cwd,
        createdAt: Date.now(),
      })
    return this.path
  }

  private async drain(): Promise<void> {
    while (this.queue.length && !this.closed) {
      const p = this.queue.shift()!
      await this.turn(p.turnId, p.input)
    }
  }

  /**
   * Окно истории для провайдера. Начало стоит на месте, пока окно не переполнится: иначе каждый ход отрезал бы
   * старейшую реплику, начало запроса менялось бы и кеш провайдера переписывался бы целиком на каждом ходу.
   */
  private trimmedHistory(): ChatMessage[] {
    const h = this.history
    let chars = 0
    for (let i = this.historyStart; i < h.length; i++) chars += h[i]!.text.length
    if (chars > HISTORY_CHARS) {
      let i = this.historyStart
      // последняя реплика уходит всегда, даже если одна больше лимита
      while (i < h.length - 1 && chars > HISTORY_CHARS * HISTORY_REFILL) chars -= h[i++]!.text.length
      while (i < h.length - 1 && h[i]!.role !== 'user') i++
      this.historyStart = i
    }
    const out: ChatMessage[] = h.slice(this.historyStart).map((m) => ({ role: m.role, text: m.text, images: m.images }))
    while (out.length && out[0]!.role !== 'user') out.shift()
    return out
  }

  private async turn(turnId: string, input: UserTurnInput): Promise<void> {
    this._running = true
    const started = Date.now()
    this.emit({ type: 'turn.started', turnId })
    this.emit({ type: 'session.state', state: 'running' })
    const path = this.ensureFile()
    this.store.append(path, { t: 'user', id: turnId, ts: started, text: input.text, images: input.images?.length })
    // картинки уходят только с этим сообщением: в журнал пишется их число, при повторе истории — без них
    this.history.push({ id: turnId, role: 'user', text: input.text, images: input.images as ContentImage[] | undefined })

    const messageId = randomUUID()
    let text = ''
    let thinking = ''
    let announced = false
    const announce = () => {
      if (announced) return
      announced = true
      this.emit({ type: 'message.started', messageId, model: this.opts.model })
    }
    this.abort = new AbortController()
    let stop: StopReason = 'end_turn'
    let errorText: string | undefined
    let model = this.opts.model
    let usage: TokenUsage | undefined
    let cost: number | undefined
    try {
      const r = await this.backend.run(
        { model: this.opts.model, effort: this.opts.effort, system: this.opts.system, messages: this.trimmedHistory() },
        {
          text: (d) => {
            announce()
            text += d
            this.emit({ type: 'text.delta', messageId, index: 1, text: d })
          },
          thinking: (d) => {
            announce()
            thinking += d
            this.emit({ type: 'thinking.delta', messageId, index: 0, text: d })
          },
          notice: (level, text) => this.emit({ type: 'notice', level, text }),
        },
        this.abort.signal,
      )
      stop = this.abort.signal.aborted ? 'interrupted' : r.stop
      if (r.model) model = r.model
      usage = r.usage
      cost = r.costUsd
      if (r.usage) {
        for (const k of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) this.usageTotal[k] += r.usage[k]
        this.emit({ type: 'usage.updated', usage: { ...this.usageTotal }, costUsd: r.costUsd !== undefined ? this.costTotal + r.costUsd : undefined })
        if (r.contextWindow) {
          const used = r.usage.input + r.usage.cacheRead + r.usage.cacheWrite + r.usage.output
          this.emit({ type: 'context.updated', usedTokens: used, maxTokens: r.contextWindow, percent: (used / r.contextWindow) * 100, model })
        }
      }
      if (r.costUsd !== undefined) this.costTotal += r.costUsd
      if (r.error) {
        errorText = r.error.message
        this.emit({ type: 'error', code: r.error.code, message: r.error.message, retryable: true })
      }
      if (stop === 'refusal') this.emit({ type: 'notice', level: 'warning', text: t('Модель отказалась отвечать на этот запрос (refusal). Переформулируйте его или начните новый чат.') })
      if (model !== this.opts.model) this.emit({ type: 'notice', level: 'info', text: t('Ответила запасная модель {model}: основная отклонила запрос.', { model }) })
    } catch (e) {
      stop = this.abort.signal.aborted ? 'interrupted' : 'error'
      if (stop === 'error') {
        errorText = redactSecrets((e as Error).message ?? String(e))
        this.log('warn', `чат ${this.opts.provider}: ${errorText}`)
        this.emit({ type: 'error', code: 'INTERNAL', message: errorText, retryable: true })
      }
    }
    if (thinking) this.emit({ type: 'thinking.final', messageId, index: 0, text: thinking })
    if (text) this.emit({ type: 'text.final', messageId, index: 1, text })
    // без ответа запрос остаётся в истории: два user подряд провайдеры склеивают сами
    if (text) this.history.push({ id: messageId, role: 'assistant', text })
    this.store.append(path, {
      t: 'assistant',
      id: messageId,
      ts: Date.now(),
      model,
      text,
      thinking: thinking || undefined,
      stop,
      usage,
      costUsd: cost,
      error: errorText,
    })
    this.abort = null
    this._running = this.queue.length > 0
    this.emit({ type: 'turn.completed', turnId, stop, durationMs: Date.now() - started, costUsd: this.costTotal || undefined })
    if (!this._running && !this.closed) this.emit({ type: 'session.state', state: 'idle' })
  }

  async interrupt(): Promise<void> {
    // очередь тоже сбрасывается: Stop — «хватит», а не «следующий»
    for (const p of this.queue.splice(0)) this.emit({ type: 'turn.completed', turnId: p.turnId, stop: 'interrupted', durationMs: 0 })
    this.abort?.abort()
  }

  respond(_requestId: string, _response: InteractionResponse): void {
    // у чата без инструментов нет запросов разрешений
  }

  async setMode(_mode: PermissionModeId): Promise<void> {
    // режимы разрешений — только у агентов
  }

  async setModel(model: string): Promise<void> {
    this.opts.model = model
  }

  setEffort(effort: Effort | undefined): void {
    this.opts.effort = effort
  }

  close(): void {
    this.closed = true
    this.queue = []
    this.abort?.abort()
  }
}

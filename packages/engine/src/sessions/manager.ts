import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { forbiddenFolder } from '@efpat/shared/forbiddenFolder'
import { MAIN_CLAUDE_ID, PROVIDERS, capsOf, isClaudeCodeAgent, isLocalEndpoint, kimiEndpointOf, normalizeLocalEndpoint, type AccountInfo } from '@efpat/shared/accounts'
import { kimiRouteEnv } from '../providers/claude/kimi'
import { vpnBlocked, vpnDownText, vpnLostText } from '@efpat/shared'
import { assertVpn } from '../vpn'
import { t } from '@efpat/shared/i18n'
import type {
  AgentEnvelope,
  AgentEvent,
  ModelChoice,
  OpenSessionRequest,
  PermissionModeId,
  RewindResult,
  SessionInfo,
  UserTurnInput,
} from '@efpat/shared/agent'
import type { EngineContext } from '../context'
import { ClaudeSession } from '../providers/claude/session'
import { projectFiles } from '../providers/claude/sessionOptions'
import { ChatSession } from '../providers/chat/session'
import { CodexSession } from '../providers/codex/session'
import { AnthropicBackend } from '../providers/chat/anthropic'
import { OPENAI_BASE_URL, OpenAiBackend } from '../providers/chat/openai'
import { GrokBackend } from '../providers/grok/backend'
import { TranscriptStore } from '../transcripts/store'
import { bangBlocks, bangForSend, BANG_TIMEOUT_MS, keepBang, runBang } from '../proc/bang'
import { shells, type ShellId } from '../proc/shells'
import { buildChildEnv } from '../proc/env'
import { compactCommand, idleCompactSkip, idleFireAt } from './idleCompact'
import type { AccountAccess, ProviderSession } from './types'

const RING = 20_000
const MAX_LIVE = 6
// не раньше, чем истечёт кеш промпта (у подписки Claude Code — до часа): продолжение новым процессом собирает
// системный промпт заново, и весь контекст переписывается в кеш, а живой процесс читал бы его из кеша
const IDLE_MS = 60 * 60_000

interface Entry {
  req: OpenSessionRequest
  info: SessionInfo
  session: ProviderSession | null
  starting: Promise<ProviderSession> | null
  ring: AgentEnvelope[]
  seq: number
  lastActive: number
  /** форк уже создан — дальше продолжаем новую сессию, а не форкаем снова */
  forkDone: boolean
  /** папку чата отметили доверенной, пока агент был занят: перезапуск процесса — перед следующим сообщением */
  restartPending?: boolean
  /** вывод команд «!», ещё не отправленный агенту: уйдёт блоками перед следующим сообщением (не командой «/…») */
  bang?: string[]
  /** идущие команды «!» — «Стоп» гасит и их */
  bangRuns?: Set<AbortController>
  /** пометки для агента (откат файлов): уйдут блоком перед следующим сообщением, как вывод «!» */
  notes?: string[]
  /** сжатие в простое (idleCompact.ts): таймер, последнее обращение к модели, контекст и статус лимита по потоку */
  idle?: { timer?: ReturnType<typeof setTimeout>; activityAt?: number; tokens?: number; limitStatus?: string; armedSeq?: number }
}

const fail = (code: string, message: string) => Object.assign(new Error(message), { code })

/** Папка для сравнения: Windows не различает регистр. */
const folderKey = (p: string) => resolve(p).toLowerCase()

/** Путь файла для показа: внутри рабочей папки — относительный, иначе как есть. */
function relativeTo(cwd: string, file: string): string {
  const rel = relative(cwd, file)
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : file
}

/** Примечание агенту о смене инструкции чата посреди сессии (системный промпт продолжения не меняется). */
export function instructionNote(text: string): string {
  return `<system-reminder>${
    text
      ? t('Пользователь задал новую инструкцию этого чата (AI Code Lab). Она действует с этого сообщения и заменяет прежнюю: {text}', { text: text.slice(0, 20_000) })
      : t('Пользователь убрал инструкцию этого чата (AI Code Lab): прежняя инструкция больше не действует.')
  }</system-reminder>`
}

/** Примечание агенту после отката: уходит блоком перед следующим сообщением пользователя. */
export function rewindNote(files: readonly string[]): string {
  const list = files.slice(0, 50).join(', ') + (files.length > 50 ? ` (+${files.length - 50})` : '')
  return `<system-reminder>${t('Пользователь откатил файлы к состоянию до одного из своих прошлых сообщений (AI Code Lab). Ваши правки после того сообщения в этих файлах отменены: {files}. Перед новой правкой перечитайте эти файлы.', { files: list })}</system-reminder>`
}

/** Без аккаунтов (тесты, старые вкладки): основной вход Claude Code. */
const NO_ACCOUNTS: AccountAccess = {
  get: async (id) => (id === MAIN_CLAUDE_ID ? { id, provider: 'claude-subscription', label: 'Claude', builtin: true, createdAt: 0 } : null),
  secret: async () => null,
  home: async () => {
    throw fail('NOT_FOUND', t('Аккаунт не найден'))
  },
  record: async () => undefined,
}

/**
 * Сессии агентов и чатов движка. Окно может переподключиться (перезагрузка) — события хранятся
 * кольцевым буфером и отдаются по seq. Процесс CLI запускается лениво; живых — не больше шести,
 * простаивающие засыпают и продолжаются (resume) при следующем сообщении. Чаты по API процесса
 * не держат и не засыпают.
 */
export class SessionManager {
  private entries = new Map<string, Entry>()
  /** недоверенные папки, о которых в этом запуске уже предупредили (folderKey) */
  private untrustedNoticed = new Set<string>()
  private listeners = new Set<(env: AgentEnvelope) => void>()
  private models: ModelChoice[] = []
  private timer: NodeJS.Timeout
  readonly transcripts: TranscriptStore

  constructor(
    private readonly ctx: EngineContext,
    private readonly accounts: AccountAccess = NO_ACCOUNTS,
  ) {
    ctx.onModels = (m) => (this.models = m)
    this.transcripts = new TranscriptStore(ctx.transcriptsDir)
    this.timer = setInterval(() => this.sweepIdle(), 60_000)
    this.timer.unref?.()
  }

  onEnvelope(l: (env: AgentEnvelope) => void): () => void {
    this.listeners.add(l)
    return () => this.listeners.delete(l)
  }

  private emit(entry: Entry, event: AgentEvent): void {
    // лимиты из потока чата не на основном входе — лимиты его аккаунта, а не общие (строка состояния)
    if (event.type === 'limits.updated' && event.snapshot.source === 'stream' && entry.info.accountId && entry.info.accountId !== MAIN_CLAUDE_ID)
      event = { ...event, snapshot: { ...event.snapshot, accountId: entry.info.accountId } }
    const env: AgentEnvelope = { sessionId: entry.info.chatId, seq: ++entry.seq, ts: Date.now(), event }
    entry.info.lastSeq = env.seq
    if (event.type === 'session.started') {
      entry.info.nativeId = event.nativeId
      entry.info.model = event.model
    }
    if (event.type === 'session.state') entry.info.state = event.state
    // простой — от последнего события, а не от сообщения пользователя: ход, начатый самим CLI (отчёт субагента), — тоже работа
    entry.lastActive = env.ts
    this.trackIdle(entry, event, env)
    entry.ring.push(env)
    if (entry.ring.length > RING) entry.ring.splice(0, entry.ring.length - RING)
    for (const l of this.listeners) l(env)
  }

  async open(req: OpenSessionRequest): Promise<SessionInfo> {
    const existing = this.entries.get(req.chatId)
    if (existing) return existing.info
    const spec = PROVIDERS[req.provider]
    if (!spec) throw fail('NOT_SUPPORTED', t('Неизвестный провайдер'))
    if (spec.unavailable) throw fail('NOT_SUPPORTED', spec.unavailable)
    const account = await this.accountFor(req)
    const surface = req.provider === 'anthropic-api' && req.surface === 'agent' && account?.agentMode ? 'agent' : req.provider === 'claude-subscription' || req.provider === 'codex-chatgpt' || req.provider === 'kimi-code' ? 'agent' : 'chat'
    const nativeId = req.origin && req.origin.type !== 'new' ? req.origin.nativeId : null
    const chat = surface === 'chat'
    const entry: Entry = {
      req: { ...req, surface },
      info: {
        chatId: req.chatId,
        provider: req.provider,
        accountId: account?.id,
        surface,
        nativeId,
        cwd: req.cwd,
        model: req.model,
        effort: req.effort,
        mode: chat ? undefined : (req.mode ?? 'default'),
        state: nativeId && !chat ? 'hibernated' : 'starting',
        caps: capsOf({ provider: req.provider }, surface),
        lastSeq: 0,
      },
      session: null,
      starting: null,
      ring: [],
      seq: 0,
      lastActive: Date.now(),
      forkDone: false,
    }
    this.entries.set(req.chatId, entry)
    // новый агент прогреваем сразу (MCP-серверы и скилы грузятся секунды), чат по API открываем сразу
    // (история продолжения показывается в ленте); продолжение агента — по первому сообщению.
    // без VPN (если он обязателен) не прогреваем: процесс агента сам ходит в сеть ещё до первого сообщения
    const offline = vpnBlocked(this.ctx.vpn)
    if (offline) this.emit(entry, { type: 'notice', level: 'warning', text: vpnDownText() })
    if ((!nativeId || chat) && !offline)
      void this.ensure(entry).catch((e: Error & { code?: string }) => {
        this.emit(entry, { type: 'error', code: 'INTERNAL', message: e.message, retryable: true })
        this.emit(entry, { type: 'session.state', state: 'closed' })
      })
    else this.emit(entry, { type: 'session.state', state: 'hibernated' })
    return entry.info
  }

  private async accountFor(req: OpenSessionRequest): Promise<AccountInfo | null> {
    const id = req.accountId ?? (req.provider === 'claude-subscription' ? MAIN_CLAUDE_ID : undefined)
    if (!id) throw fail('NO_ACCOUNT', t('Не выбран аккаунт для чата'))
    const a = await this.accounts.get(id)
    if (!a) throw fail('NO_ACCOUNT', t('Аккаунт этого чата удалён — откройте новый чат с другим аккаунтом'))
    if (a.provider !== req.provider) throw fail('NO_ACCOUNT', t('Аккаунт не соответствует провайдеру чата'))
    return a
  }

  private ensure(entry: Entry): Promise<ProviderSession> {
    if (entry.session) return Promise.resolve(entry.session)
    if (vpnBlocked(this.ctx.vpn)) return Promise.reject(fail('VPN_DOWN', vpnDownText()))
    if (!entry.starting) {
      this.enforceLiveLimit(entry)
      entry.starting = this.create(entry).then(
        (s) => {
          entry.starting = null
          // VPN пропал, пока процесс поднимался: не запускать
          if (vpnBlocked(this.ctx.vpn)) {
            s.close()
            throw fail('VPN_DOWN', vpnDownText())
          }
          entry.session = s
          s.start()
          return s
        },
        (e) => {
          entry.starting = null
          throw e
        },
      )
    }
    return entry.starting
  }

  private async create(entry: Entry): Promise<ProviderSession> {
    const req = entry.req
    const emit = (e: AgentEvent) => {
      if (e.type === 'session.started' && req.origin?.type === 'fork') entry.forkDone = true
      this.emit(entry, e)
    }
    const fork = req.origin?.type === 'fork' && !entry.forkDone
    const resume = entry.info.nativeId ?? undefined
    const account = await this.accountFor(req)
    if (!account) throw fail('NO_ACCOUNT', t('Не выбран аккаунт'))

    if (entry.info.surface === 'agent') {
      // без папки SDK отвечает невнятным «binary failed to launch» (spawn → ENOENT из-за cwd)
      if (!existsSync(entry.info.cwd)) throw fail('NO_CWD', t('Рабочая папка не найдена: {cwd}. Выберите другую — щелчком по папке в шапке чата.', { cwd: entry.info.cwd }))
      // Codex: обычный вход пользователя (~/.codex), разговор — thread app-server; форка пока нет
      if (req.provider === 'codex-chatgpt') {
        if (fork) throw fail('NOT_SUPPORTED', t('Форк чата Codex пока не поддерживается — продолжите его или начните новый'))
        return new CodexSession(
          {
            cwd: entry.info.cwd,
            model: entry.info.model || req.model || account.model || account.models?.[0],
            effort: entry.info.effort,
            mode: entry.info.mode,
            resume,
            transcript: { store: this.transcripts, accountId: account.id, accountLabel: account.label },
          },
          this.ctx,
          emit,
        )
      }
      // Claude Code: основной вход, доп. аккаунт в своей папке, ключ Claude API или Kimi Code (адрес и модель Kimi)
      const configDir = req.provider === 'claude-subscription' && !account.builtin ? await this.accounts.home(account.id) : undefined
      const keyed = req.provider === 'anthropic-api' || req.provider === 'kimi-code'
      const apiKey = keyed ? ((await this.accounts.secret(account.id)) ?? undefined) : undefined
      if (keyed && !apiKey) throw fail('NO_KEY', t('У аккаунта не задан ключ API'))
      let routeEnv: Record<string, string> | undefined
      if (req.provider === 'kimi-code') {
        entry.info.model = entry.info.model || req.model || account.model || PROVIDERS['kimi-code'].defaultModel
        routeEnv = kimiRouteEnv(kimiEndpointOf(account), entry.info.model)
      }
      // доверена ли папка: грузить ли из неё настройки проекта Claude Code (F3). Нет функции (тесты) — доверяем
      const trusted = this.ctx.trustCheck ? await this.ctx.trustCheck(entry.info.cwd).catch(() => false) : true
      // недоверенная папка молча теряет хуки, разрешения и .mcp.json проекта — в журнале строка есть, в чате не было ничего.
      // Предупреждаем, только если есть что терять, и раз на папку за запуск приложения: иначе — в каждом новом чате
      if (!trusted && !this.untrustedNoticed.has(folderKey(entry.info.cwd))) {
        const files = projectFiles(entry.info.cwd)
        if (files.length) {
          this.untrustedNoticed.add(folderKey(entry.info.cwd))
          const why = forbiddenFolder(resolve(entry.info.cwd))
          emit({
            type: 'notice',
            level: 'warning',
            text: [
              t('Папка {cwd} не отмечена доверенной, поэтому файлы проекта не загружаются: {files}. Хуки, env и разрешения из них не действуют, MCP-серверы из .mcp.json не запускаются. Работают ваши настройки и CLAUDE.md из папки .claude профиля и ваши MCP-серверы.', { cwd: entry.info.cwd, files: files.join(', ') }),
              why ? t('Доверенной эту папку не отметить: {why}.', { why }) : '',
            ]
              .filter(Boolean)
              .join(' '),
            ...(why ? {} : { action: { kind: 'trust-folder' as const, path: entry.info.cwd } }),
          })
        }
      }
      return new ClaudeSession(
        {
          cwd: entry.info.cwd,
          model: entry.info.model ?? req.model,
          effort: entry.info.effort,
          mode: entry.info.mode,
          resume,
          forkSession: fork || undefined,
          resumeAt: fork && req.origin?.type === 'fork' ? req.origin.atMessageId : undefined,
          apiKey,
          configDir,
          trusted,
          appendPrompt: req.appendPrompt,
          routeEnv,
        },
        this.ctx,
        emit,
      )
    }

    const model = entry.info.model || req.model || account.model || account.models?.[0] || PROVIDERS[req.provider].defaultModel
    if (!model) throw fail('NO_MODEL', t('Не выбрана модель — нажмите «Проверить» у аккаунта, чтобы получить список моделей'))
    entry.info.model = model
    let backend
    switch (req.provider) {
      case 'anthropic-api': {
        const key = await this.accounts.secret(account.id)
        if (!key) throw fail('NO_KEY', t('У аккаунта не задан ключ API'))
        backend = new AnthropicBackend({ apiKey: key, fetch: this.ctx.fetch, label: account.label })
        break
      }
      case 'openai-api': {
        const key = await this.accounts.secret(account.id)
        if (!key) throw fail('NO_KEY', t('У аккаунта не задан ключ API'))
        backend = new OpenAiBackend({ provider: 'openai-api', baseUrl: OPENAI_BASE_URL, apiKey: key, label: account.label, fetch: this.ctx.fetch })
        break
      }
      case 'local-openai': {
        const ep = normalizeLocalEndpoint(account.baseUrl ?? '')
        if ('error' in ep) throw fail('BAD_ENDPOINT', ep.error)
        const key = await this.accounts.secret(account.id)
        backend = new OpenAiBackend({ provider: 'local-openai', baseUrl: ep.url, apiKey: key ?? undefined, label: account.label, fetch: isLocalEndpoint(ep.url) ? this.ctx.directFetch : this.ctx.fetch })
        break
      }
      case 'grok-subscription':
        backend = new GrokBackend(this.ctx, await this.accounts.home(account.id))
        break
      default:
        throw fail('NOT_SUPPORTED', t('Этот провайдер пока не поддерживается'))
    }
    return new ChatSession(
      {
        provider: req.provider,
        accountId: account.id,
        accountLabel: account.label,
        model,
        effort: entry.info.effort,
        cwd: entry.info.cwd,
        resume: !fork ? resume : undefined,
        fork: fork && req.origin?.type === 'fork' ? { id: req.origin.nativeId, at: req.origin.atMessageId } : undefined,
        replay: req.replayHistory !== false,
      },
      backend,
      this.transcripts,
      emit,
      (level, msg) => this.ctx.log(level, msg),
    )
  }

  /** Процесс держат только агенты (Claude Code); чаты по API засыпать не нужно. */
  private holdsProcess(e: Entry): boolean {
    return !!e.session && !(e.session instanceof ChatSession)
  }

  /**
   * Сжатие в простое (idleCompact.ts, как `idleCompaction` у Claude Code): после хода агента на подписке Claude таймер на
   * 90% срока часового кеша; новый запрос его снимает. Контекст и статус лимита — из событий потока.
   */
  private trackIdle(e: Entry, event: AgentEvent, env: AgentEnvelope): void {
    if (e.info.provider !== 'claude-subscription' || !isClaudeCodeAgent(e.info.provider, e.info.surface)) return
    const idle = (e.idle ??= {})
    if (event.type === 'context.updated') idle.tokens = event.usedTokens
    else if (event.type === 'limits.updated' && event.snapshot.source === 'stream' && event.snapshot.status) idle.limitStatus = event.snapshot.status
    else if (event.type === 'user.message' || event.type === 'turn.started') {
      if (idle.timer) clearTimeout(idle.timer)
      idle.timer = undefined
    } else if (event.type === 'turn.completed') {
      idle.activityAt = env.ts
      this.armIdle(e)
    }
  }

  private armIdle(e: Entry): void {
    const idle = e.idle!
    if (idle.timer) clearTimeout(idle.timer)
    idle.timer = undefined
    if (!this.ctx.idleCompact?.enabled || idle.activityAt === undefined) return
    const at = idleFireAt(idle.activityAt)
    idle.armedSeq = e.seq
    idle.timer = setTimeout(() => void this.fireIdle(e, at), Math.max(0, at - Date.now()))
    idle.timer.unref?.()
  }

  private async fireIdle(e: Entry, at: number): Promise<void> {
    const idle = e.idle!
    idle.timer = undefined
    // чат закрыт, усыплён (Remote Control, обрыв VPN, предел процессов) — процесса, который сжимать дёшево, нет
    if (this.entries.get(e.info.chatId) !== e || !e.session) return
    const settings = this.ctx.idleCompact
    const skip = idleCompactSkip({
      settings,
      hourCache: true,
      lateMs: Math.max(0, Date.now() - at),
      tokens: idle.tokens,
      // после взвода пришли только служебные события (контекст, лимиты) — это не новый запрос
      newerRequest: e.ring.some((x) => x.seq > (idle.armedSeq ?? 0) && (x.event.type === 'user.message' || x.event.type === 'turn.started')),
      busy: !!e.session && this.busy(e),
      limitStatus: idle.limitStatus,
    })
    this.ctx.log('info', `сжатие в простое: чат ${e.info.chatId}, контекст ${idle.tokens ?? '?'}, ${skip ?? 'сжимаю'}`)
    if (skip || !settings) return
    try {
      await this.send(e.info.chatId, { text: compactCommand(settings.prompt) })
    } catch (err) {
      this.ctx.log('warn', `сжатие в простое не началось: ${(err as Error).message}`)
      return
    }
    // размер — заново после сжатия: без свежего замера следующий таймер не сожмёт ещё раз
    idle.tokens = undefined
    this.emit(e, { type: 'notice', level: 'info', text: t('Чат простаивал почти час — сжимаю контекст, пока кеш промпта ещё тёплый: так дешевле, чем перечитывать историю после сброса.') })
  }

  /** Занятый процесс не усыпляем: закрытие обрывает идущую команду, а продолжение о ней уже не узнает. */
  private busy(e: Entry): boolean {
    return e.session!.busy ?? e.session!.running
  }

  private enforceLiveLimit(except: Entry): void {
    const live = [...this.entries.values()].filter((e) => this.holdsProcess(e) && e !== except)
    if (live.length < MAX_LIVE) return
    const idle = live.filter((e) => !this.busy(e)).sort((a, b) => a.lastActive - b.lastActive)
    for (const e of idle.slice(0, live.length - MAX_LIVE + 1)) this.hibernate(e, 'live-limit')
  }

  private hibernate(entry: Entry, why: 'idle' | 'live-limit' | 'restart' | 'remote'): void {
    if (!this.holdsProcess(entry)) return
    this.ctx.log('info', `агент уснул (${why}): ${entry.info.chatId}`)
    // уснувший (простой, Remote Control, обрыв VPN) сжатием в простое не будим: тёплого процесса нет
    if (entry.idle?.timer) clearTimeout(entry.idle.timer)
    if (entry.idle) entry.idle.timer = undefined
    entry.session!.close()
    entry.session = null
    this.emit(entry, { type: 'session.state', state: 'hibernated' })
  }

  private sweepIdle(): void {
    const now = Date.now()
    for (const e of this.entries.values()) if (this.holdsProcess(e) && !this.busy(e) && now - e.lastActive > IDLE_MS) this.hibernate(e, 'idle')
  }

  private get(chatId: string): Entry {
    const e = this.entries.get(chatId)
    if (!e) throw fail('NO_SESSION', t('Сессия не открыта'))
    return e
  }

  async send(chatId: string, input: UserTurnInput): Promise<{ turnId: string }> {
    const e = this.get(chatId)
    assertVpn(this.ctx)
    if (input.images?.length && !e.info.caps.images) throw fail('BAD_REQUEST', t('Этот провайдер не принимает картинки'))
    // папку отметили доверенной, пока агент отвечал: новый процесс с продолжением подхватит настройки проекта
    if (e.restartPending && e.session && !this.busy(e)) {
      e.restartPending = false
      this.hibernate(e, 'restart')
    }
    const pending = [...(e.notes ?? []), ...(e.bang ?? [])]
    const context = bangForSend(input.text, pending)
    const s = await this.ensure(e)
    const turnId = s.send(context ? { ...input, context } : input)
    if (context) {
      e.bang = undefined
      e.notes = undefined
    }
    return { turnId }
  }

  /**
   * Откат файлов к состоянию до сообщения пользователя (чекпойнты Claude Code). dryRun — только посчитать. Настоящий
   * откат сначала берёт список файлов предпросмотром, после — пометка в ленте и примечание агенту к следующему
   * сообщению: модель помнит свои правки, а их уже нет. Только агент Claude Code и только не во время хода.
   */
  async rewindFiles(chatId: string, messageId: string, dryRun: boolean): Promise<RewindResult> {
    const e = this.get(chatId)
    if (e.info.surface !== 'agent') throw fail('BAD_REQUEST', t('Откат файлов есть только у агента Claude'))
    if (e.session && this.busy(e)) throw fail('BUSY', t('Агент работает — остановите ход, потом откатывайте файлы'))
    const s = await this.ensure(e)
    if (!(s instanceof ClaudeSession)) throw fail('BAD_REQUEST', t('Откат файлов есть только у агента Claude'))
    const preview = await s.rewindFiles(messageId, true)
    if (dryRun || !preview.canRewind || !preview.files?.length) return preview
    const done = await s.rewindFiles(messageId, false)
    if (!done.canRewind) return done
    const shown = preview.files.map((f) => relativeTo(e.info.cwd, f))
    this.ctx.log('info', `откат файлов: ${shown.length} файл(ов), чат ${chatId}`)
    this.emit(e, { type: 'notice', level: 'info', text: t('Файлы откачены к состоянию до запроса: {files}', { files: shown.join(', ') }) })
    e.notes = [...(e.notes ?? []), rewindNote(shown)]
    return { ...done, files: preview.files, insertions: preview.insertions, deletions: preview.deletions }
  }

  /**
   * Команда «!» из поля ввода: выполняется в папке чата без модели (как bash-режим Claude Code CLI), в ленте — карточка
   * Bash, вывод уходит агенту блоками перед следующим сообщением. Только агент Claude Code.
   */
  async bang(chatId: string, command: string, shellId?: ShellId): Promise<{ id: string; exitCode: number | null }> {
    const e = this.get(chatId)
    // вывод уйдёт модели — только агенту Claude Code (подписка или ключ Claude API в режиме агента)
    const claudeAgent = isClaudeCodeAgent(e.info.provider, e.info.surface)
    if (!claudeAgent) throw fail('BAD_REQUEST', t('Команды «!» работают только в чате с агентом Claude'))
    if (!existsSync(e.info.cwd)) throw fail('NO_CWD', t('Рабочая папка не найдена: {cwd}. Выберите другую — щелчком по папке в шапке чата.', { cwd: e.info.cwd }))
    // консоль — из найденных на машине (proc/shells.ts); не задана — Windows PowerShell, как раньше
    const shell = shellId ? shells().find((s) => s.id === shellId) : undefined
    if (shellId && !shell) throw fail('BAD_REQUEST', t('Консоль «{shell}» на этой машине не найдена', { shell: shellId }))
    const id = `bang:${randomUUID()}`
    const ac = new AbortController()
    ;(e.bangRuns ??= new Set()).add(ac)
    this.emit(e, { type: 'tool.started', toolUseId: id, name: 'Bash', kind: 'shell' })
    this.emit(e, { type: 'tool.input', toolUseId: id, name: 'Bash', input: { command, description: `! ${shell ? `[${shell.label}] ` : ''}${command.split('\n')[0]}` }, partial: false })
    const r = await runBang(command, e.info.cwd, buildChildEnv({ kind: 'shell', proxy: this.ctx.proxy }), ac.signal, shell).finally(() => e.bangRuns?.delete(ac))
    const notes = [r.timedOut ? t('Остановлено: дольше {n} мин', { n: BANG_TIMEOUT_MS / 60_000 }) : '', ac.signal.aborted ? t('Остановлено пользователем') : '']
    const text = [r.stdout.trimEnd(), r.stderr.trimEnd(), ...notes].filter(Boolean).join('\n')
    this.emit(e, { type: 'tool.result', toolUseId: id, ok: r.exitCode === 0, text: text || t('Команда ничего не вывела'), truncated: r.truncated })
    e.bang = keepBang(e.bang, bangBlocks(command, r))
    return { id, exitCode: r.exitCode }
  }

  async interrupt(chatId: string): Promise<void> {
    const e = this.get(chatId)
    for (const ac of e.bangRuns ?? []) ac.abort()
    await e.session?.interrupt()
  }

  respond(chatId: string, requestId: string, response: Parameters<ProviderSession['respond']>[1]): void {
    this.get(chatId).session?.respond(requestId, response)
  }

  async setMode(chatId: string, mode: PermissionModeId): Promise<void> {
    const e = this.get(chatId)
    if (!e.info.caps.permissions) return
    e.info.mode = mode
    await e.session?.setMode(mode)
  }

  async setModel(chatId: string, model: string): Promise<void> {
    const e = this.get(chatId)
    e.info.model = model
    await e.session?.setModel(model)
  }

  /** Смена усилия, рабочей папки или инструкции чата — у агента перезапуск процесса с продолжением той же сессии. */
  restartWith(chatId: string, patch: { effort?: SessionInfo['effort']; cwd?: string; appendPrompt?: string }): SessionInfo {
    const e = this.get(chatId)
    if (patch.effort) e.info.effort = patch.effort
    if (patch.cwd) e.info.cwd = patch.cwd
    if (patch.appendPrompt !== undefined) {
      const text = patch.appendPrompt.trim()
      e.req = { ...e.req, appendPrompt: text || undefined }
      // сессия уже идёт: при продолжении Claude Code берёт системный промпт из снимка сессии, и новая инструкция туда
      // не попадёт (проба scripts/spikes/append-prompt, 10.11.2026) — агент получит её примечанием со следующим
      // сообщением, перезапуск не нужен
      if (e.info.nativeId && !patch.effort && !patch.cwd) {
        e.notes = [...(e.notes ?? []), instructionNote(text)]
        return e.info
      }
    }
    if (e.session instanceof ChatSession) e.session.setEffort(e.info.effort)
    // Codex берёт усилие со следующего хода — перезапуск нужен только при смене папки
    else if (e.session instanceof CodexSession && !patch.cwd) e.session.setEffort(e.info.effort)
    else if (e.session) this.hibernate(e, 'restart')
    return e.info
  }

  /**
   * Папку отметили доверенной («Доверять папке…» под предупреждением): агенты в ней и во вложенных перезапускаются с
   * продолжением той же сессии и подхватывают настройки проекта. Занятый — перед следующим сообщением.
   */
  retrust(path: string): number {
    const root = folderKey(path)
    const under = (cwd: string) => folderKey(cwd) === root || folderKey(cwd).startsWith(root.endsWith(sep) ? root : root + sep)
    let n = 0
    for (const e of this.entries.values()) {
      if (!under(e.info.cwd)) continue
      this.untrustedNoticed.delete(folderKey(e.info.cwd))
      if (!this.holdsProcess(e)) continue
      if (this.busy(e)) e.restartPending = true
      else this.hibernate(e, 'restart')
      n++
    }
    return n
  }

  /**
   * Отдать сессию другому процессу Claude Code (Remote Control в терминале): процесс агента засыпает, лента и чат
   * остаются; следующее сообщение продолжит ту же сессию с resume. Во время хода — отказ: закрытие оборвало бы его.
   */
  release(chatId: string): { released: boolean } {
    const e = this.get(chatId)
    if (!this.holdsProcess(e)) return { released: false }
    if (this.busy(e)) throw fail('BUSY', t('Агент ещё работает — дождитесь конца хода или остановите его'))
    this.hibernate(e, 'remote')
    return { released: true }
  }

  close(chatId: string): void {
    const e = this.entries.get(chatId)
    if (!e) return
    if (e.idle?.timer) clearTimeout(e.idle.timer)
    for (const ac of e.bangRuns ?? []) ac.abort()
    e.session?.close()
    this.entries.delete(chatId)
  }

  snapshot(chatId: string, sinceSeq = 0): { info: SessionInfo; events: AgentEnvelope[] } {
    const e = this.get(chatId)
    return { info: e.info, events: e.ring.filter((x) => x.seq > sinceSeq) }
  }

  list(): SessionInfo[] {
    return [...this.entries.values()].map((e) => e.info)
  }

  modelChoices(): ModelChoice[] {
    return this.models
  }

  /**
   * VPN пропал («Работать только при подключённом VPN»): идущие ходы остановить, процессы агентов закрыть (продолжение —
   * по следующему сообщению, когда сеть вернётся), в каждый затронутый чат — предупреждение. Возвращает число чатов.
   */
  async vpnLost(): Promise<number> {
    let n = 0
    for (const e of this.entries.values()) {
      const s = e.session
      if (!s) continue
      const running = this.busy(e)
      for (const ac of e.bangRuns ?? []) ac.abort()
      // прерывание по сети может не дойти — не ждём дольше 3 с
      if (running) await Promise.race([s.interrupt().catch(() => undefined), new Promise((r) => setTimeout(r, 3000))])
      const held = this.holdsProcess(e)
      if (held) {
        s.close()
        e.session = null
        this.emit(e, { type: 'session.state', state: 'hibernated' })
      }
      if (running || held) {
        this.emit(e, { type: 'notice', level: 'warning', text: vpnLostText() })
        n++
      }
    }
    return n
  }

  closeAll(): void {
    clearInterval(this.timer)
    for (const e of this.entries.values()) e.session?.close()
    this.entries.clear()
  }
}

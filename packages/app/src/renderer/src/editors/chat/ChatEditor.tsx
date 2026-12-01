import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { ContentImage, Effort, OpenSessionRequest, PermissionModeId, ProviderKind } from '@efpat/shared/agent'
import { MAIN_CLAUDE_ID, PROVIDERS, capsOf, modelOptionsOf, type AccountInfo, type ModelOption } from '@efpat/shared/accounts'
import { locale, t } from '@efpat/shared/i18n'
import { useAccounts } from '../../accounts/store'
import { engineCall } from '../../engine/client'
import type { TranscriptView } from '@efpat/shared/history'
import { useCodeRunner } from '../../chat/codeRunner'
import { getChat, markActive, openChat, subscribeChat, useChats } from '../../chat/store'
import { compactCommand, hasHourCache, needsCompactAfterIdle } from '../../chat/cacheRule'
import { CacheTimer } from './CacheTimer'
import { confirmBudget } from '../../chat/budget'
import { forkAtPrompt, rewindToPrompt } from '../../chat/rewind'
import { limitReset, sendTime, showScheduleMenu } from '../../chat/schedule'
import { isOverdue, type ScheduledSend } from '../../chat/scheduleRule'
import { onComposerInsert } from '../../chat/composerBus'
import type { ChatWorktree } from '../../chat/worktree'
import { askText } from '../../workbench/Dialogs'
import { RewindButton } from './RewindButton'
import { freezeView, frozenView, itemsAfterSnapshot } from '../../chat/snapshot'
import { historyCall, useHistory } from '../../history/client'
import { forkSession, openTranscript, sessionDetails, sessionMenu } from '../../history/actions'
import { showContextMenu } from '../../workbench/ContextMenu'
import type { SessionMeta } from '@efpat/shared/history'
import { useApp } from '../../state/app'
import { notify } from '../../state/notify'
import { invoke } from '../../ipc'
import { basename } from '../../files/paths'
import type { EditorProps, PanelMeta } from '../registry'
import { chatHeaderActions } from './headerActions'
import { CodeRun, FeedCwd, ItemView } from './Items'
import { ToEndButton } from './ToEndButton'
import { Critter, CritterSeed } from './Critters'
import { InteractionCard } from './Interactions'
import { Composer, useCompactContext, useSlashCommands } from './Composer'
import { PromptToc } from '../history/PromptToc'
import { scrollToTop } from '../../workbench/scroll'
import { useSelectionOverlay } from '../selectionPort'
import { focusTerminal, isRemoteCommand, remoteChat, stopRemote, useRemote } from '../../remote/remoteControl'

export interface ChatParams {
  chatId: string
  provider: ProviderKind
  /** аккаунт (у старых вкладок нет — основной вход Claude Code) */
  accountId?: string
  /** anthropic-api: чат или агент Claude Code на ключе */
  surface?: 'chat' | 'agent'
  cwd: string
  model?: string
  effort?: Effort
  mode?: PermissionModeId
  /** id сессии Claude Code: появляется после старта, по нему чат продолжается после перезапуска */
  nativeId?: string
  /** открыть как форк сессии nativeId (с сообщения atMessageId) */
  fork?: boolean
  atMessageId?: string
  title?: string
  /** черновик в поле ввода (форк из истории) — исчезает после первой отправки */
  draft?: string
  /** отправить черновик сразу, как сессия откроется (сообщение уже набрано в поле ввода транскрипта) */
  autoSend?: boolean
  /** сообщение, отложенное до времени («Отправить позже», «Продолжить после сброса лимита») */
  scheduled?: ScheduledSend
  /** задача Jira, которую открывали из этого чата (подсказка в следующий раз) */
  jiraKey?: string
  /** чат в отдельной ветке: рабочее дерево git (при закрытии — вопрос, что с ним сделать) */
  worktree?: ChatWorktree
  /** агент Claude: своя инструкция этого чата, дописывается к системному промпту */
  appendPrompt?: string
}

// сколько записей прошлой переписки показывать в чате (вся — во вкладке транскрипта)
const PAST_SHOWN = 200

// чаты, чей черновик уже отправлен сам (эффект может сработать дважды)
const autoSent = new Set<string>()

/** Запрос движку: новая сессия, продолжение или форк — по параметрам вкладки. */
export function openRequest(p: ChatParams): OpenSessionRequest {
  return {
    chatId: p.chatId,
    provider: p.provider,
    accountId: p.accountId,
    surface: p.surface,
    cwd: p.cwd,
    model: p.model,
    effort: p.effort,
    mode: p.mode,
    origin: p.nativeId ? (p.fork ? { type: 'fork', nativeId: p.nativeId, atMessageId: p.atMessageId } : { type: 'resume', nativeId: p.nativeId }) : { type: 'new' },
    ...(p.appendPrompt ? { appendPrompt: p.appendPrompt } : {}),
  }
}

export const STATE_LABEL: Record<string, string> = {
  starting: t('Запуск…'),
  idle: t('Готов'),
  running: t('Работает'),
  requires_action: t('Ждёт ответа'),
  hibernated: t('Спит'),
  closed: t('Остановлен'),
}

export const MODES: [PermissionModeId, string][] = [
  ['default', t('Спрашивать')],
  ['acceptEdits', t('Принимать правки')],
  ['plan', t('Планирование')],
  ['auto', t('Авто')],
]
const EFFORT_LABEL: Record<Effort, string> = { low: t('Низкое'), medium: t('Среднее'), high: t('Высокое'), xhigh: t('Очень высокое'), max: t('Максимальное') }
const EFFORTS: [Effort, string][] = (['low', 'medium', 'high', 'xhigh', 'max'] as Effort[]).map((e): [Effort, string] => [e, EFFORT_LABEL[e]])
const DEFAULT_MODELS = [
  { value: 'opus', displayName: 'Opus' },
  { value: 'sonnet', displayName: 'Sonnet' },
  { value: 'haiku', displayName: 'Haiku' },
  { value: 'fable', displayName: 'Fable' },
]

/** Модели для выбора: у подписки Claude — список CLI (пока его нет — короткие имена), у остальных — каталог провайдера и то, что сообщил сервер. */
export function useModelList(provider: ProviderKind, account: AccountInfo | undefined): ModelOption[] {
  const models = useChats((s) => s.models)
  if (provider === 'claude-subscription') return models.length ? models : DEFAULT_MODELS
  return account ? modelOptionsOf(account) : PROVIDERS[provider].models
}

/**
 * Выбор модели. Модель не из списка (полное имя, которое сообщила сессия) — отдельной строкой; пустое значение —
 * строка sessionLabel (продолжение без явной модели: Claude Code сам возвращает модель сессии).
 */
export function ModelSelect({ value, list, sessionLabel, onChange }: { value: string; list: ModelOption[]; sessionLabel?: string; onChange: (model: string) => void }) {
  return (
    <select className="select small" value={value} title={t('Модель')} onChange={(e) => onChange(e.target.value)}>
      {value === '' ? <option value="">{sessionLabel ?? '—'}</option> : !list.some((m) => m.value === value) && <option value={value}>{value}</option>}
      {list.map((m) => (
        <option key={m.value} value={m.value}>
          {m.displayName}
        </option>
      ))}
    </select>
  )
}

/** Выбор усилия (у провайдера без уровней — ничего). У агента смена перезапускает процесс с продолжением сессии. */
export function EffortSelect({ provider, value, agent, onChange }: { provider: ProviderKind; value: Effort | undefined; agent: boolean; onChange: (effort: Effort) => void }) {
  const spec = PROVIDERS[provider]
  const efforts = EFFORTS.filter(([v]) => spec.efforts.includes(v))
  const current = value ?? useApp.getState().settings?.chat.effort ?? 'high'
  if (!efforts.length) return null
  return (
    <select
      className="select small"
      value={current}
      title={agent ? t('Усилие (перезапускает процесс с продолжением сессии)') : t('Усилие (со следующего сообщения)')}
      onChange={(e) => onChange(e.target.value as Effort)}
    >
      {!spec.efforts.includes(current) && <option value={current}>{t('Усилие: {effort}', { effort: EFFORT_LABEL[current] })}</option>}
      {efforts.map(([v, l]) => (
        <option key={v} value={v}>
          {t('Усилие: {effort}', { effort: l })}
        </option>
      ))}
    </select>
  )
}

/** Переведённая фраза с {name} внутри → текст с подстановкой жирным (фраза не дробится на куски). */
function withBold(phrase: string, name: string, value: ReactNode): ReactNode {
  const [before, after] = phrase.split(`{${name}}`)
  return (
    <>
      {before}
      <b>{value}</b>
      {after}
    </>
  )
}

export function chatTitle(text: string): string {
  const s = text.replace(/\s+/g, ' ').trim()
  return s.length > 32 ? `${s.slice(0, 31)}…` : s || t('Чат')
}

export function ChatEditor({ params, api }: EditorProps<ChatParams>) {
  const chat = getChat(params.chatId)
  const version = useSyncExternalStore(
    useCallback((cb) => subscribeChat(params.chatId, cb), [params.chatId]),
    () => chat.builder.version + (chat.info ? 1_000_000 : 0) + (chat.error ? 2_000_000 : 0),
  )
  const loadModels = useChats((s) => s.loadModels)
  const accountId = params.accountId ?? (params.provider === 'claude-subscription' ? MAIN_CLAUDE_ID : undefined)
  const account = useAccounts((s) => s.list.find((a) => a.id === accountId))
  const spec = PROVIDERS[params.provider]
  const agent = params.provider === 'claude-subscription' || params.provider === 'codex-chatgpt' || params.surface === 'agent'
  const caps = capsOf({ provider: params.provider }, agent ? 'agent' : 'chat')
  const b = chat.builder
  // агент Claude Code (подписка или ключ API в режиме агента): его скилы и команды «/», кнопка «Handoff»
  const claudeAgent = agent && params.provider !== 'codex-chatgpt'
  // сессия в индексе истории: Claude Code — его журнал, Codex — журнал приложения (Codex прошлое при продолжении не присылает)
  const pastKey = params.provider === 'codex-chatgpt' ? `app:${params.nativeId}` : `claude:${params.nativeId}`
  const commands = useSlashCommands(b, claudeAgent)
  const compactCtx = useCompactContext(b, b.session?.nativeId ?? params.nativeId)
  const feed = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  // где была лента, пока вкладка была на экране; и пролистана ли вверх (кнопка «к концу»)
  const lastTop = useRef<number | null>(null)
  const [awayFromEnd, setAwayFromEnd] = useState(false)
  // пока лента плавно едет в конец, промежуточные события прокрутки не должны снова показать кнопку и бросить «держаться низа»
  const scrollingToEnd = useRef(false)
  const toEnd = () => {
    const el = feed.current
    if (!el) return
    stick.current = true
    scrollingToEnd.current = true
    setAwayFromEnd(false)
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }
  const [showTodos, setShowTodos] = useState(true)
  // сессия в истории (форк и меню сессии в шапке, как у транскрипта): появляется, когда индекс прочёл её журнал
  const sessionKey = agent && (b.session?.nativeId ?? params.nativeId) ? (params.provider === 'codex-chatgpt' ? 'app:' : 'claude:') + (b.session?.nativeId ?? params.nativeId) : undefined
  const [sessionMeta, setSessionMeta] = useState<SessionMeta | null>(null)
  const indexVersion = useHistory((s) => s.version)
  useEffect(() => {
    if (!sessionKey) return setSessionMeta(null)
    let alive = true
    void sessionDetails(sessionKey)
      .then((d) => alive && setSessionMeta(d.meta ?? null))
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [sessionKey, sessionMeta ? 0 : indexVersion])
  // прошлая переписка продолжаемой сессии (Claude Code при продолжении её не присылает — модель помнит, экран нет)
  const [past, setPast] = useState<TranscriptView | null>(() => frozenView(params.chatId) ?? null)
  // автоотправка черновика не прошла — он возвращается в поле ввода (новое поле с этим текстом)
  const [restored, setRestored] = useState<{ text: string; n: number } | null>(null)

  // вкладка продолжает сессию агента (открыли из истории, перезапустили приложение) — показать её переписку;
  // снимок — после openChat, чтобы события, которые движок отдаёт заново, оказались до границы
  const wantsPast = agent && !!params.nativeId && !params.fork
  const loadPast = async () => {
    if (!wantsPast || frozenView(params.chatId)) return
    const v = await historyCall<TranscriptView>('transcript', { key: pastKey, agentId: '' }).catch(() => null)
    if (v?.items.length && !frozenView(params.chatId)) {
      freezeView(params.chatId, v)
      setPast(v)
      // кеш промпта считается от последнего обращения к модели — оно в прошлой переписке
      markActive(params.chatId, Object.values(v.anchors).reduce((m, a) => (a.ts > m ? a.ts : m), 0))
    }
  }
  // при запуске приложения индекс дочитывает журналы позже, чем открываются вкладки: переписки в нём ещё нет —
  // взять её, когда индекс обновит эту сессию (пока в чате не писали: иначе граница снимка разъехалась бы с лентой)
  const updated = useHistory((s) => s.updated)
  useEffect(() => {
    if (past || !wantsPast || !updated.includes(pastKey)) return
    // снимок — только после открытия чата в движке (иначе повтор прошлых событий лёг бы после границы), и пока в чате не писали
    const c = getChat(params.chatId)
    if (!c.info || c.builder.items.some((i) => i.kind === 'prompt')) return
    void loadPast()
  }, [updated])

  // открыть сессию в движке (новую, продолжить или форк); набранное в транскрипте — отправить сразу
  useEffect(() => {
    void openChat(openRequest(params)).then(async () => {
      await loadPast()
      if (!params.autoSend || !params.draft || getChat(params.chatId).error || autoSent.has(params.chatId)) return
      autoSent.add(params.chatId)
      const draft = params.draft
      void send(draft, []).then((ok) => {
        if (!ok) setRestored((r) => ({ text: draft, n: (r?.n ?? 0) + 1 }))
      })
    })
  }, [params.chatId])

  // id сессии и заголовок вкладки — в параметры (переживают перезапуск)
  useEffect(() => {
    const nid = b.session?.nativeId
    const firstPrompt = b.items.find((i) => i.kind === 'prompt')
    // заголовок даёт первый запрос и дальше не меняется (после перезапуска лента начинается с нового запроса)
    // заголовок, который придумал Claude Code (generate_session_title, как в расширении VS Code), сильнее всего
    const title = b.title ?? params.title ?? (firstPrompt && firstPrompt.kind === 'prompt' ? chatTitle(firstPrompt.text) : undefined)
    // режим меняется и без шапки: одобрение плана, сам агент (EnterPlanMode)
    const mode = b.mode ?? params.mode
    if ((nid && nid !== params.nativeId) || (title && title !== params.title) || mode !== params.mode) {
      api.updateParameters({ ...params, nativeId: nid ?? params.nativeId, fork: nid && nid !== params.nativeId ? false : params.fork, title, mode })
      if (title && title !== params.title) api.setTitle(title)
    }
    if (b.session && params.provider === 'claude-subscription') void loadModels()
  }, [version])

  useLayoutEffect(() => {
    const el = feed.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [version, past])
  // карточки дорисовываются и после события (подсветка кода, markdown, картинки) — внизу держаться низа
  useEffect(() => {
    const el = feed.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight
    })
    const observeAll = () => {
      for (const c of el.children) ro.observe(c)
    }
    observeAll()
    const mo = new MutationObserver(observeAll)
    mo.observe(el, { childList: true })
    return () => {
      ro.disconnect()
      mo.disconnect()
    }
  }, [])
  // переключились на вкладку чата (она не размонтируется, пока скрыта) — к последнему сообщению
  useEffect(() => {
    // вернулись на вкладку — туда, где были: в конец, только если и уходили из конца (открыл файл по
    // ссылке из ленты, вернулся — лента в конце, а не у ссылки)
    const d = api.onDidVisibilityChange((e) => {
      if (!e.isVisible) return
      requestAnimationFrame(() => {
        const el = feed.current
        if (!el) return
        if (stick.current) el.scrollTop = el.scrollHeight
        else if (lastTop.current !== null) el.scrollTop = lastTop.current
      })
    })
    return () => d.dispose()
  }, [api])

  const running = chat.info?.state === 'running' || b.state === 'running' || b.state === 'requires_action'
  const state = b.state === 'starting' && chat.info?.state === 'hibernated' ? 'hibernated' : b.state

  // Remote Control: сессия отдана терминалу — здесь не пишем, пока он жив
  const remoteTerm = useRemote((s) => {
    const nid = b.session?.nativeId ?? params.nativeId
    return nid ? s.chats[nid] : undefined
  })
  const remoteTermRef = useRef(remoteTerm)
  remoteTermRef.current = remoteTerm
  const remoteTarget = () => ({
    chatId: params.chatId,
    cwd: params.cwd,
    title: params.title,
    provider: params.provider,
    accountId: params.accountId,
    nativeId: b.session?.nativeId ?? params.nativeId,
  })
  const remoteHere = claudeAgent && params.provider === 'claude-subscription' && (!params.accountId || params.accountId === MAIN_CLAUDE_ID)

  // не отправилось (нет VPN, «Отмена» в вопросе о лимите…) — набранное
  // остаётся в поле ввода
  const send = async (text: string, images: ContentImage[]): Promise<boolean> => {
    // «/remote-control», «/rc» — Remote Control приложения: Agent SDK эту команду не выполняет
    if (isRemoteCommand(text) && claudeAgent) {
      void remoteChat(remoteTarget())
      return true
    }
    if (remoteTermRef.current) {
      notify('warning', t('Чат сейчас в Remote Control — пишите с телефона или из claude.ai/code. Чтобы вернуться сюда, остановите Remote Control.'))
      return false
    }
    if (!(await confirmBudget(params))) return false
    // сжатие в простое (движок, пока кеш тёплый) пропущено — компьютер спал, приложение было закрыто — и кеш остыл:
    // большой контекст сначала сжать, иначе запрос перепишет в кеш его весь (chat/cacheRule.ts)
    const auto = useApp.getState().settings?.chat.autoCompact
    const st = getChat(params.chatId)
    if (
      claudeAgent &&
      hasHourCache(params.provider) &&
      auto &&
      needsCompactAfterIdle({
        enabled: auto.afterIdle,
        minTokens: auto.minTokens,
        activeAt: st.activeAt,
        now: Date.now(),
        tokens: st.builder.context?.usedTokens,
        hasHistory: !!(st.builder.session?.nativeId ?? params.nativeId),
        text,
      })
    ) {
      notify('info', t('Кеш промпта остыл, а контекст большой — сначала сжимаю его (/compact), затем отправлю сообщение.'))
      const compacted = await engineCall('agent.send', { chatId: params.chatId, input: { text: compactCommand(auto.prompt) } }).then(
        () => true,
        (e: Error) => {
          notify('error', e.message)
          return false
        },
      )
      if (!compacted) return false
    }
    stick.current = true
    // превью (открыли щелчком по сессии в «Чатах») после первого сообщения — постоянная вкладка
    if (params.draft || (params as ChatParams & PanelMeta).__preview) api.updateParameters({ ...params, draft: undefined, autoSend: undefined, __preview: false })
    return engineCall('agent.send', { chatId: params.chatId, input: { text, images: images.length ? images : undefined } }).then(
      () => true,
      (e: Error) => {
        notify('error', e.message)
        return false
      },
    )
  }
  const stop = () => void engineCall('agent.interrupt', { chatId: params.chatId }).catch(() => undefined)
  // ▶ у блока кода в ответе — как команда «!» в выбранной консоли; вывод уйдёт агенту со следующим сообщением.
  // Не в режиме планирования: там агент только читает, и выполнять предложенное рано
  const codeRunner = useCodeRunner(params.chatId, claudeAgent && (b.mode ?? params.mode) !== 'plan')

  // отложенная отправка: время и текст — в параметрах вкладки (переживают перезапуск), таймер — пока вкладка открыта
  const latest = useRef({ params, send })
  latest.current = { params, send }
  const subscription = params.provider === 'claude-subscription' && (!params.accountId || params.accountId === MAIN_CLAUDE_ID)
  const setScheduled = (s: ScheduledSend | undefined) => api.updateParameters({ ...latest.current.params, scheduled: s })
  const schedule = (text: string, at: number) => {
    if (latest.current.params.scheduled) notify('info', t('Прежнее отложенное сообщение заменено новым'))
    setScheduled({ at, text })
  }
  const fireScheduled = async () => {
    const s = latest.current.params.scheduled
    if (!s) return
    setScheduled(undefined)
    // не ушло (вопрос о лимите, секрет в сообщении…) — текст возвращается в поле ввода
    if (!(await latest.current.send(s.text, []))) setRestored((r) => ({ text: s.text, n: (r?.n ?? 0) + 1 }))
  }
  const cancelScheduled = () => {
    const s = latest.current.params.scheduled
    setScheduled(undefined)
    if (s) setRestored((r) => ({ text: s.text, n: (r?.n ?? 0) + 1 }))
  }
  const sched = params.scheduled
  // приложение было закрыто в момент отправки — само не уходит, решает пользователь
  const overdue = !!sched && isOverdue(sched.at, Date.now())
  useEffect(() => {
    if (!sched || isOverdue(sched.at, Date.now())) return
    const tm = window.setTimeout(() => void fireScheduled(), Math.max(0, sched.at - Date.now()))
    return () => window.clearTimeout(tm)
  }, [sched?.at, sched?.text])
  // своя инструкция чата (агент Claude): дописывается к системному промпту, смена — перезапуск процесса с продолжением
  const editInstruction = async () => {
    const v = await askText(
      t('Инструкция этого чата'),
      t('Дописывается к системному промпту агента только в этом чате — например, «отвечай кратко» или «к каждой правке пиши тест». Пустое поле — без инструкции. Действует со следующего сообщения.'),
      latest.current.params.appendPrompt ?? '',
      '',
      { multiline: true },
    )
    if (v === null) return
    const appendPrompt = v.trim()
    api.updateParameters({ ...latest.current.params, appendPrompt: appendPrompt || undefined })
    void engineCall('agent.restart', { chatId: params.chatId, appendPrompt }).catch((e: Error) => notify('error', e.message))
  }
  // вставка в поле ввода из карточки Jira и других вкладок
  const [insert, setInsert] = useState<{ text: string; n: number } | undefined>()
  useEffect(() => onComposerInsert(params.chatId, (text) => setInsert((cur) => ({ text, n: (cur?.n ?? 0) + 1 }))), [params.chatId])
  // «Спросить ИИ о выделенном» в ленте: Ctrl+I, кнопка, правая кнопка; по умолчанию запрос — в поле ввода этого чата
  const ask = useSelectionOverlay(
    feed,
    () =>
      feed.current
        ? {
            kind: 'feed',
            el: feed.current,
            title: api.title ?? latest.current.params.title ?? t('Чат'),
            cwd: latest.current.params.cwd,
            here: { chatId: params.chatId, insert: (text) => setInsert((cur) => ({ text, n: (cur?.n ?? 0) + 1 })) },
          }
        : null,
    api.id,
  )
  // упёрлись в лимит подписки — продолжить, когда он сбросится
  const continueAfterReset = () => {
    const reset = subscription ? limitReset() : null
    return reset ? (
      <button className="btn small" onClick={() => schedule(t('Продолжай с того места, где остановился.'), reset)}>
        <i className="codicon codicon-history" /> {t('Продолжить после сброса — {time}', { time: sendTime(reset) })}
      </button>
    ) : undefined
  }

  const setMode = (mode: PermissionModeId) => {
    api.updateParameters({ ...params, mode })
    void engineCall('agent.setMode', { chatId: params.chatId, mode }).catch((e: Error) => notify('error', e.message))
  }
  const setModel = (model: string) => {
    api.updateParameters({ ...params, model })
    void engineCall('agent.setModel', { chatId: params.chatId, model }).catch((e: Error) => notify('error', e.message))
  }
  const setEffort = (effort: Effort) => {
    api.updateParameters({ ...params, effort })
    void engineCall('agent.restart', { chatId: params.chatId, effort }).catch((e: Error) => notify('error', e.message))
  }
  const changeFolder = async () => {
    const dir = await invoke('dialog.pickFolder', { title: t('Рабочая папка агента'), defaultPath: params.cwd })
    if (!dir) return
    api.updateParameters({ ...params, cwd: dir })
    void engineCall('agent.restart', { chatId: params.chatId, cwd: dir })
  }

  const history = useMemo(() => b.items.filter((i) => i.kind === 'prompt').map((i) => (i.kind === 'prompt' ? i.text : '')), [version])
  // лента: прошлая переписка продолжаемой сессии, потом текущая; оглавление — её запросы в том же порядке
  const liveItems = past ? itemsAfterSnapshot(params.chatId) : b.items
  const tocPrompts = useMemo(
    () => [...(past?.items.slice(-PAST_SHOWN) ?? []), ...liveItems].flatMap((it) => (it.kind === 'prompt' ? [{ id: it.id, text: it.text, ts: it.ts }] : [])),
    [version, past],
  )
  const jumpToPrompt = (k: number) => {
    const el = feed.current?.querySelectorAll<HTMLElement>(':scope > .chat-prompt')[k]
    if (!el) return
    stick.current = false
    scrollToTop(el, { offset: 8 })
  }
  // откат к запросу (агент Claude Code): файлы — через процесс этого чата, переписка — форком с того же запроса
  const nativeId = b.session?.nativeId ?? params.nativeId
  const rewindAction = (messageId: string, text: string) =>
    claudeAgent ? (
      <RewindButton
        run={() =>
          rewindToPrompt({
            chatId: params.chatId,
            cwd: params.cwd,
            messageId,
            text,
            fork: nativeId ? () => forkAtPrompt(nativeId, messageId, text) : undefined,
          })
        }
      />
    ) : undefined
  const childItems = useCallback((id: string) => b.children.get(id), [b])
  const subagent = useCallback((id: string) => b.subagents.get(id), [b])
  const modelList = useModelList(params.provider, account)
  const currentModel =
    params.model ??
    chat.info?.model ??
    (params.provider === 'claude-subscription' ? (useApp.getState().settings?.chat.model ?? 'opus') : (modelList[0]?.value ?? ''))
  const done = b.todos.filter((td) => td.status === 'completed').length

  return (
    <div className="chat">
      <div className="chat-header">
        <span
          className="chat-account"
          title={`${spec.title}${account?.identity?.email ? ` · ${account.identity.email}` : ''}${agent && params.provider === 'anthropic-api' ? ` · ${t('агент Claude Code на ключе API')}` : ''}`}
        >
          <i className={`codicon codicon-${spec.icon}`} /> {account?.label ?? spec.title}
        </span>
        {caps.fileAccess === 'workspace' && (
          <button className="chip-btn" title={t('Рабочая папка: {cwd}\nЩелчок — сменить', { cwd: params.cwd })} onClick={() => void changeFolder()}>
            <i className="codicon codicon-folder" /> {basename(params.cwd)}
          </button>
        )}
        <ModelSelect value={currentModel} list={modelList} onChange={setModel} />
        <EffortSelect provider={params.provider} value={params.effort} agent={agent} onChange={setEffort} />
        {caps.permissions && (
          <select className="select small" value={b.mode ?? params.mode ?? 'default'} title={t('Режим разрешений')} onChange={(e) => setMode(e.target.value as PermissionModeId)}>
            {MODES.filter(([v]) => v !== 'plan' || caps.planMode).map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        )}
        {claudeAgent && (
          <button
            className={`chip-btn${params.appendPrompt ? ' on' : ''}`}
            title={params.appendPrompt ? t('Инструкция этого чата: {text}', { text: params.appendPrompt.slice(0, 300) }) : t('Своя инструкция этого чата — дописывается к системному промпту')}
            onClick={() => void editInstruction()}
          >
            <i className="codicon codicon-note" /> {t('Инструкция')}
          </button>
        )}
        {remoteHere && (
          <button
            className={`chip-btn${remoteTerm ? ' on' : ''}`}
            title={
              remoteTerm
                ? t('Чат сейчас в Remote Control — щелчок покажет вкладку терминала')
                : t('Remote Control: продолжить этот чат с телефона или из claude.ai/code')
            }
            onClick={() => (remoteTerm ? focusTerminal(remoteTerm) : void remoteChat(remoteTarget()))}
          >
            <i className="codicon codicon-remote" /> Remote
          </button>
        )}
        {chatHeaderActions().map((a) => (
          <a.Component key={a.id} params={params} api={api} setParams={(patch) => api.updateParameters({ ...latest.current.params, ...patch })} />
        ))}
        <div className="spacer" />
        {/* как в шапке транскрипта: форк сессии и её меню — когда сессия уже есть в истории */}
        {sessionMeta && (
          <>
            <button
              className="btn small"
              title={t('Новая сессия с копией этой истории, исходная не меняется. Чтобы попробовать другой ход или продолжить сессию, которая идёт в другом окне')}
              onClick={() => forkSession(sessionMeta)}
            >
              <i className="codicon codicon-repo-forked" /> {t('Форк')}
            </button>
            <button
              className="icon-btn"
              title={t('Ещё: продолжить в отдельной вкладке, звезда, название, теги, экспорт, id сессии')}
              onClick={(e) => {
                // звезда, название, теги могли поменяться в другом месте — меню по свежим сведениям
                const at = { clientX: e.clientX, clientY: e.clientY, preventDefault: () => undefined }
                void sessionDetails(sessionMeta.key)
                  .then((d) => d.meta ?? sessionMeta)
                  .catch(() => sessionMeta)
                  .then((m) => showContextMenu(at, sessionMenu(m)))
              }}
            >
              <i className="codicon codicon-ellipsis" />
            </button>
          </>
        )}
        <span className={`chat-state ${state}`}>
          <i className={`codicon codicon-${state === 'running' ? 'loading codicon-modifier-spin' : state === 'requires_action' ? 'bell-dot' : 'circle-filled'}`} />
          {STATE_LABEL[state] ?? state}
        </span>
        {b.context && (
          <span className="muted small" title={t('{used} из {max} токенов', { used: b.context.usedTokens.toLocaleString(locale()), max: b.context.maxTokens.toLocaleString(locale()) })}>
            {t('контекст {percent}%', { percent: Math.round(b.context.percent) })}
          </span>
        )}
        {b.limits?.source === 'codex' && (
          <span
            className="muted small"
            title={[
              t('Лимиты подписки Codex'),
              b.limits.fiveHour?.resetsAt ? t('5 часов: сброс {when}', { when: new Date(b.limits.fiveHour.resetsAt).toLocaleString(locale(), { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' }) }) : '',
              b.limits.sevenDay?.resetsAt ? t('7 дней: сброс {when}', { when: new Date(b.limits.sevenDay.resetsAt).toLocaleString(locale(), { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' }) }) : '',
            ]
              .filter(Boolean)
              .join('\n')}
          >
            {t('Codex: 5 ч {five}% · 7 дн {week}%', { five: Math.round((b.limits.fiveHour?.utilization ?? 0) * 100), week: Math.round((b.limits.sevenDay?.utilization ?? 0) * 100) })}
          </span>
        )}
        {b.costUsd !== undefined && (
          <span
            className="muted small"
            title={params.provider === 'claude-subscription' ? t('Стоимость по тарифам API с открытия вкладки (по подписке не списывается)') : t('Стоимость по тарифам API с открытия вкладки (списывается с ключа)')}
          >
            ${b.costUsd.toFixed(2)}
          </span>
        )}
      </div>

      <CodeRun.Provider value={codeRunner}>
      <FeedCwd.Provider value={params.cwd}>
      {/* зверёк хода: один и тот же в «Размышляет…» и в «Агент работает…», со следующим сообщением — другой */}
      <CritterSeed.Provider value={`${params.chatId}:${history.length}`}>
      <div className="chat-body">
      <PromptToc prompts={tocPrompts} onJump={jumpToPrompt} />
      <ToEndButton show={awayFromEnd} onClick={toEnd} />
      {claudeAgent && hasHourCache(params.provider) && <CacheTimer activeAt={chat.activeAt} running={running} tokens={b.context?.usedTokens} />}
      <div
        className="chat-feed"
        ref={feed}
        onScroll={(e) => {
          const el = e.currentTarget
          // скрытая вкладка (высота 0) прокрутку не меняет — иначе потеряли бы место
          if (!el.clientHeight) return
          lastTop.current = el.scrollTop
          const fromEnd = el.scrollHeight - el.scrollTop - el.clientHeight
          if (scrollingToEnd.current) {
            if (fromEnd < 80) scrollingToEnd.current = false
            return
          }
          stick.current = fromEnd < 80
          setAwayFromEnd(fromEnd > 300)
        }}
        onWheel={() => (scrollingToEnd.current = false)}
        onMouseUp={ask.onMouseUp}
        onKeyUp={ask.onKeyUp}
        onContextMenu={ask.onContextMenu}
      >
        {chat.error && <div className="chat-notice error">{chat.error}</div>}
        {past && (
          <div className="chat-past muted small">
            <i className="codicon codicon-history" />{' '}
            {past.items.length > PAST_SHOWN
              ? t('Ранее в этой сессии — последние {shown} из {total} записей', { shown: PAST_SHOWN, total: past.items.length })
              : t('Ранее в этой сессии')}{' '}
            <button className="link-inline" onClick={() => openTranscript({ key: pastKey, title: params.title })}>
              {t('Открыть транскрипт')}
            </button>
          </div>
        )}
        {past?.items.slice(-PAST_SHOWN).map((it) => {
          // у прошлой переписки id элемента — из индекса; точка отката — uuid записи журнала
          const anchor = it.kind === 'prompt' ? past.anchors[it.id] : undefined
          return <ItemView key={`past:${it.id}`} item={it} actions={anchor?.kind === 'prompt' && it.kind === 'prompt' ? rewindAction(anchor.uuid, it.text) : undefined} />
        })}
        {b.items.length === 0 && !past && !chat.error && (
          <div className="chat-empty">
            <div className="chat-empty-logo" />
            <h2>
              {agent
                ? params.provider === 'claude-subscription'
                  ? t('Чат с Claude')
                  : params.provider === 'codex-chatgpt'
                    ? t('Чат с Codex')
                    : t('Агент Claude Code на ключе API')
                : t('Чат: {name}', { name: account?.label ?? spec.title })}
            </h2>
            <p className="muted">
              {agent ? (
                <>
                  {params.provider === 'codex-chatgpt'
                    ? withBold(t('Codex работает в папке {cwd} под вашим входом Codex: AGENTS.md, ваши настройки и MCP-серверы Codex. Режим «Спрашивать» — только чтение, о записи Codex спросит.'), 'cwd', params.cwd)
                    : withBold(t('Агент работает в папке {cwd} с вашими настройками Claude Code: CLAUDE.md, скилы и MCP-серверы.'), 'cwd', params.cwd)}
                  {params.provider === 'anthropic-api' ? ` ${t('Оплата — по ключу API.')}` : ''}
                  {params.nativeId ? ` ${t('Сессия продолжается — модель помнит прошлый разговор.')}` : ''}
                </>
              ) : (
                <>{t('Обычный чат без инструментов: модель не видит файлов этого компьютера — нужное вставьте в сообщение. История хранится в приложении и находится поиском.')}</>
              )}
            </p>
          </div>
        )}
        {liveItems.map((it) =>
          it.kind === 'interaction' ? (
            <InteractionCard key={it.id} chatId={params.chatId} it={it} />
          ) : (
            // id запроса этого запуска = uuid сообщения, ушедшего в Claude Code (ClaudeSession.send) — он же точка отката
            <ItemView
              key={it.id}
              item={it}
              childItems={childItems}
              subagent={subagent}
              actions={it.kind === 'prompt' && !it.queued ? rewindAction(it.id, it.text) : it.kind === 'error' && it.code === 'RATE_LIMITED' ? continueAfterReset() : undefined}
            />
          ),
        )}
        {running && b.items.length > 0 && (
          <div className="chat-working muted small">
            <Critter mode={state === 'requires_action' ? 'idle' : 'run'} /> {state === 'requires_action' ? t('Ждёт вашего ответа') : t('Агент работает…')}
          </div>
        )}
        {ask.button}
      </div>
      </div>
      </CritterSeed.Provider>
      </FeedCwd.Provider>
      </CodeRun.Provider>

      {b.todos.length > 0 && (
        <div className="chat-todos">
          <div className="chat-todos-head" onClick={() => setShowTodos((s) => !s)}>
            <i className={`codicon codicon-chevron-${showTodos ? 'down' : 'right'}`} /> {t('Задачи {done}/{total}', { done, total: b.todos.length })}
          </div>
          {showTodos && (
            <ul className="todo-list">
              {b.todos.map((td, i) => (
                <li key={i} className={`todo ${td.status}`}>
                  <i className={`codicon codicon-${td.status === 'completed' ? 'pass-filled' : td.status === 'in_progress' ? 'loading codicon-modifier-spin' : 'circle-large-outline'}`} />
                  <span>{td.status === 'in_progress' && td.activeForm ? td.activeForm : td.content}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {sched && (
        <div className={`chat-scheduled${overdue ? ' overdue' : ''}`} title={sched.text}>
          <i className={`codicon codicon-${overdue ? 'warning' : 'clock'}`} />
          <span className="ellipsis">
            {overdue
              ? t('Не отправлено в {time}: приложение было закрыто — «{text}»', { time: sendTime(sched.at), text: sched.text.replace(/\s+/g, ' ').slice(0, 120) })
              : t('Отправится в {time}: «{text}»', { time: sendTime(sched.at), text: sched.text.replace(/\s+/g, ' ').slice(0, 120) })}
          </span>
          <button className="link-inline" onClick={() => void fireScheduled()}>
            {t('Отправить сейчас')}
          </button>
          <button className="link-inline" title={t('Текст вернётся в поле ввода')} onClick={cancelScheduled}>
            {t('Не отправлять')}
          </button>
        </div>
      )}
      {remoteTerm && (
        <div className="chat-remote">
          <i className="codicon codicon-remote" />
          <span>{t('Чат продолжается в Remote Control — с телефона или из claude.ai/code. Здесь писать нельзя, пока он работает.')}</span>
          <button className="link-inline" onClick={() => focusTerminal(remoteTerm)}>
            {t('Показать терминал')}
          </button>
          <button className="link-inline" onClick={() => stopRemote(remoteTerm)}>
            {t('Остановить Remote Control')}
          </button>
        </div>
      )}
      <Composer
        key={restored?.n ?? 0}
        running={running}
        images={caps.images}
        commands={commands}
        agent={claudeAgent}
        // сжимать нечего, пока в новом чате нет ни одного сообщения
        compact={claudeAgent ? { context: compactCtx, disabled: !b.session && !params.nativeId } : undefined}
        history={history}
        placeholder={
          running
            ? t('Сообщение встанет в очередь…')
            : agent
              ? t('Спросите агента или поручите задачу')
              : t('Сообщение')
        }
        onSend={send}
        onBang={claudeAgent ? (command) => engineCall('agent.bash', { chatId: params.chatId, command }) : undefined}
        insertSignal={insert}
        onSchedule={(body, anchor, done) =>
          showScheduleMenu(anchor, subscription, (at) => {
            schedule(body, at)
            done()
          })
        }
        onStop={stop}
        // курсор сразу — только в новом чате; вкладка с уже идущей сессией открывается со свёрнутым полем
        autoFocus={!params.nativeId}
        initialText={restored?.text ?? (params.autoSend ? undefined : params.draft)}
        cwd={caps.fileAccess === 'workspace' ? params.cwd : undefined}
      />
    </div>
  )
}

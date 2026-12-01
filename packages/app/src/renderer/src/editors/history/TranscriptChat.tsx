import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import type { DockviewPanelApi } from 'dockview-react'
import type { ContentImage, Effort, PermissionModeId, TranscriptItem } from '@efpat/shared/agent'
import type { SessionMeta, TranscriptView } from '@efpat/shared/history'
import { MAIN_CLAUDE_ID, PROVIDERS, capsOf } from '@efpat/shared/accounts'
import { t } from '@efpat/shared/i18n'
import { getChat, openChat, subscribeChat, useChats, type ChatState } from '../../chat/store'
import { freezeView, itemsAfterSnapshot } from '../../chat/snapshot'
import { confirmBudget } from '../../chat/budget'
import { useRemote } from '../../remote/remoteControl'
import { engineCall } from '../../engine/client'
import { useAccounts } from '../../accounts/store'
import { claudeChatTarget } from '../../accounts/chat'
import { useApp } from '../../state/app'
import { notify } from '../../state/notify'
import { getDockApi } from '../registry'
import { Composer, useCompactContext, useSlashCommands } from '../chat/Composer'
import { EffortSelect, MODES, ModelSelect, STATE_LABEL, openRequest, useModelList, type ChatParams } from '../chat/ChatEditor'
import { modelShort } from '../../history/format'
import { canResumeSession, confirmLiveContinue, openChatPanelOf, retryInNewChat, sessionChatParams, type TranscriptParams } from '../../history/actions'

// снимок транскрипта на момент подключения чата и граница в его ленте — chat/snapshot.ts (общий с вкладкой чата)
export { dropFrozen, freezeView, frozenView } from '../../chat/snapshot'

const chatVersion = (c: ChatState) => c.builder.version + (c.info ? 1_000_000 : 0) + (c.error ? 2_000_000 : 0)
const noop = () => () => undefined

export interface ChatFeed {
  chat?: ChatState
  version: number
  /** элементы ленты после снимка + ждущие ответа карточки (разрешение, вопрос, план) — их видно всегда */
  items: TranscriptItem[]
  running: boolean
}

/** Лента чата, подключённого к транскрипту (без чата — пусто). */
export function useChatFeed(chatId: string | undefined): ChatFeed {
  const version = useSyncExternalStore(
    useCallback((cb: () => void) => (chatId ? subscribeChat(chatId, cb) : noop()), [chatId]),
    () => (chatId ? chatVersion(getChat(chatId)) : 0),
  )
  if (!chatId) return { version, items: [], running: false }
  const chat = getChat(chatId)
  const items = itemsAfterSnapshot(chatId)
  const st = chat.builder.state
  return { chat, version, items, running: chat.info?.state === 'running' || st === 'running' || st === 'requires_action' }
}

/** Открыть в движке чат, подключённый к транскрипту (после перезапуска приложения — продолжение сессии). */
export async function ensureChatOpen(chat: ChatParams): Promise<void> {
  await openChat({ ...openRequest(chat), replayHistory: false })
}

interface Props {
  meta: SessionMeta
  params: TranscriptParams
  api: DockviewPanelApi
  /** транскрипт на экране — его снимок станет историей подключённого чата */
  view: TranscriptView
  live: boolean
  feed: ChatFeed
  history: string[]
  focusSignal: number
  /** вставка в поле ввода («Спросить ИИ о выделенном» в ленте транскрипта) */
  insertSignal?: { text: string; n: number }
  onAttach: (chat: ChatParams) => void
  onSending: () => void
}

/**
 * Поле ввода под транскриптом: первая отправка продолжает эту сессию (живую — после вопроса), следующие — в тот же
 * чат. Сверху — аккаунт, модель, усилие, режим разрешений и состояние агента.
 */
export function TranscriptComposer({ meta, params, api, view, live, feed, history, focusSignal, insertSignal, onAttach, onSending }: Props) {
  const chat = params.chat
  const settingsMode = useApp((s) => s.settings?.chat.mode) ?? 'default'
  const [pendingMode, setPendingMode] = useState<PermissionModeId>(settingsMode)
  // до первой отправки: '' — модель сессии (Claude Code при продолжении возвращает её сам), усилие — из настроек
  const [pendingModel, setPendingModel] = useState('')
  const [pendingEffort, setPendingEffort] = useState<Effort | undefined>(undefined)
  const resumable = canResumeSession(meta)
  // чем пойдёт сообщение: подключённый чат, а до отправки — вход Claude Code, которым продолжится сессия из истории
  // (чат приложения продолжается моделью из своего журнала — выбор появится после первой отправки)
  const target = chat ?? (resumable && meta.source === 'claude' ? (claudeChatTarget(true) ?? undefined) : undefined)
  const accountId = target ? (target.accountId ?? (target.provider === 'claude-subscription' ? MAIN_CLAUDE_ID : undefined)) : undefined
  const account = useAccounts((s) => (accountId ? s.list.find((a) => a.id === accountId) : undefined))
  const modelList = useModelList(target?.provider ?? 'claude-subscription', account)
  const b = feed.chat?.builder
  const spec = chat ? PROVIDERS[chat.provider] : undefined
  const caps = chat ? capsOf({ provider: chat.provider }, chat.provider === 'claude-subscription' || chat.surface === 'agent' ? 'agent' : 'chat') : undefined
  const showMode = chat ? !!caps?.permissions : resumable && meta.source !== 'app'
  const mode = chat ? (b?.mode ?? chat.mode ?? 'default') : pendingMode
  // агент Claude Code: подключённый чат подписки / ключа в режиме агента, а без чата — сессия Claude Code из истории
  // (без журнала сообщение уйдёт в новый чат Claude в её папке)
  const claudeAgent = chat
    ? (chat.provider === 'claude-subscription' || chat.surface === 'agent') && chat.provider !== 'codex-chatgpt'
    : meta.source === 'claude' || meta.source === 'history'
  const commands = useSlashCommands(b, claudeAgent)
  const compactCtx = useCompactContext(b, meta.nativeId)

  // параметры вкладки целиком (служебные __type / __preview — тоже), не только то, что пришло в props
  const panelParams = () => (getDockApi()?.getPanel(api.id)?.params as Record<string, unknown> | undefined) ?? params

  // список моделей CLI приходит от живой сессии Claude Code (до неё — короткие имена)
  const loadModels = useChats((s) => s.loadModels)
  useEffect(() => {
    if (target?.provider === 'claude-subscription') void loadModels()
  }, [target?.provider, !!b?.session])

  // параметры подключённого чата — во вкладку (переживают перезапуск) и в состояние транскрипта
  const updateChat = (c: ChatParams, patch: Partial<ChatParams>) => {
    const next = { ...c, ...patch }
    api.updateParameters({ ...panelParams(), chat: next })
    onAttach(next)
  }

  const setMode = (m: PermissionModeId) => {
    if (!chat) return setPendingMode(m)
    updateChat(chat, { mode: m })
    void engineCall('agent.setMode', { chatId: chat.chatId, mode: m }).catch((e: Error) => notify('error', e.message))
  }
  const setModel = (m: string) => {
    if (!chat) return setPendingModel(m)
    updateChat(chat, { model: m })
    void engineCall('agent.setModel', { chatId: chat.chatId, model: m }).catch((e: Error) => notify('error', e.message))
  }
  const setEffort = (e: Effort) => {
    if (!chat) return setPendingEffort(e)
    updateChat(chat, { effort: e })
    void engineCall('agent.restart', { chatId: chat.chatId, effort: e }).catch((err: Error) => notify('error', err.message))
  }

  // не отправилось (нет VPN…) — набранное остаётся в поле ввода
  const deliver = (chatId: string, text: string, images: ContentImage[]): Promise<boolean> =>
    engineCall('agent.send', { chatId, input: { text, images: images.length ? images : undefined } }).then(
      () => true,
      (e: Error) => {
        notify('error', e.message)
        return false
      },
    )

  const send = async (text: string, images: ContentImage[]): Promise<boolean | void> => {
    // сессия отдана Remote Control (вкладка терминала) — два Claude Code в одной сессии перепишут друг другу журнал
    if (meta.nativeId && useRemote.getState().chats[meta.nativeId]) {
      notify('warning', t('Чат сейчас в Remote Control — пишите с телефона или из claude.ai/code. Чтобы вернуться сюда, остановите Remote Control.'))
      return false
    }
    // лимит подписки или стоимость чата по ключу у порога — спросить до подключения чата
    const who = chat ?? target
    if (who && !(await confirmBudget({ chatId: chat?.chatId, provider: who.provider, accountId: who.accountId }))) return false
    onSending()
    if (chat) return deliver(chat.chatId, text, images)
    if (!resumable) {
      // журнала у сессии нет (остались только запросы) — продолжить её нельзя: новый чат в её папке с этим сообщением
      retryInNewChat(text, meta.cwd, true)
      return
    }
    let next: ChatParams | null
    let owned = true
    const other = openChatPanelOf(meta.nativeId)
    if (other && other.id !== api.id) {
      // сессию уже ведёт другая вкладка — пишем в тот же чат, второй процесс на один журнал не заводим
      const op = other.params as Partial<ChatParams & TranscriptParams>
      next = op.chat ?? (op as ChatParams)
      owned = false
      // модель, выбранную здесь до отправки, — и тому чату (смена модели ход не прерывает, усилие перезапустило бы его)
      if (pendingModel) {
        next = { ...next, model: pendingModel }
        void engineCall('agent.setModel', { chatId: next.chatId, model: pendingModel }).catch((e: Error) => notify('error', e.message))
      }
    } else {
      if (meta.source !== 'app') {
        const r = await confirmLiveContinue(meta, text)
        if (r === 'cancel') return false
        if (r === 'fork') return // форк открылся отдельной вкладкой и уже отправил это сообщение
      }
      next = await sessionChatParams(meta)
      if (!next) return false
      next = { ...next, mode: pendingMode, ...(pendingModel ? { model: pendingModel } : {}), ...(pendingEffort ? { effort: pendingEffort } : {}) }
    }
    freezeView(next.chatId, view)
    // вкладку-превью следующий щелчок по списку заменил бы — закрепляем вместе с подключением чата
    api.updateParameters({ ...panelParams(), chat: next, chatOwned: owned, __preview: false })
    onAttach(next)
    if (owned) await openChat({ ...openRequest(next), replayHistory: false })
    if (getChat(next.chatId).error) return
    return deliver(next.chatId, text, images)
  }

  const stop = () => {
    if (chat) void engineCall('agent.interrupt', { chatId: chat.chatId }).catch(() => undefined)
  }

  const state = b?.state ?? 'idle'
  const placeholder = feed.running
    ? t('Сообщение встанет в очередь…')
    : chat
      ? t('Сообщение агенту')
      : !resumable
        ? t('У этой сессии нет журнала — сообщение уйдёт в новый чат в её папке')
        : live
          ? t('Продолжить сессию (её сейчас ведёт другое приложение — спрошу перед отправкой)')
          : t('Продолжить сессию: сообщение агенту')

  return (
    <div className="transcript-chat">
      {feed.chat?.error && <div className="chat-notice error">{feed.chat.error}</div>}
      <div className="transcript-chat-bar small">
        <span className="muted" title={chat ? `${spec?.title ?? ''}${account?.identity?.email ? ` · ${account.identity.email}` : ''}` : ''}>
          <i className={`codicon codicon-${chat ? (spec?.icon ?? 'comment-discussion') : 'comment-discussion'}`} />{' '}
          {chat ? (account?.label ?? spec?.title) : resumable ? t('Продолжение сессии в приложении') : t('Новый чат')}
        </span>
        {target && (
          <ModelSelect
            value={chat ? (chat.model ?? feed.chat?.info?.model ?? '') : pendingModel}
            list={modelList}
            sessionLabel={params.model ? t('Модель сессии: {model}', { model: modelShort(params.model) }) : t('Модель сессии')}
            onChange={setModel}
          />
        )}
        {target && (
          <EffortSelect
            provider={target.provider}
            value={chat ? chat.effort : pendingEffort}
            agent={target.provider === 'claude-subscription' || target.surface === 'agent'}
            onChange={setEffort}
          />
        )}
        {showMode && (
          <select className="select small" value={mode} title={t('Режим разрешений')} onChange={(e) => setMode(e.target.value as PermissionModeId)}>
            {MODES.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        )}
        <div className="spacer" />
        {chat && (
          <span className={`chat-state ${state}`}>
            <i className={`codicon codicon-${state === 'running' ? 'loading codicon-modifier-spin' : state === 'requires_action' ? 'bell-dot' : 'circle-filled'}`} />
            {STATE_LABEL[state] ?? state}
          </span>
        )}
        {b?.context && <span className="muted">{t('контекст {percent}%', { percent: Math.round(b.context.percent) })}</span>}
      </div>
      <Composer
        running={feed.running}
        images={caps ? caps.images : true}
        commands={commands}
        agent={claudeAgent}
        // без журнала сессию не продолжить (сообщение уйдёт в новый чат) — и сжимать нечего
        compact={claudeAgent ? { context: compactCtx, disabled: !chat && !resumable } : undefined}
        history={history}
        placeholder={placeholder}
        onSend={send}
        // «!» — только когда чат уже подключён: команде нужна папка и сессия, куда уйдёт вывод
        onBang={chat && claudeAgent ? (command) => engineCall('agent.bash', { chatId: chat.chatId, command }) : undefined}
        onStop={stop}
        autoFocus={false}
        focusSignal={focusSignal}
        insertSignal={insertSignal}
        cwd={(chat ? (caps?.fileAccess === 'workspace' ? chat.cwd : undefined) : meta.cwd) || undefined}
      />
    </div>
  )
}

import { TranscriptBuilder, type AgentEnvelope, type ModelChoice, type OpenSessionRequest, type SessionInfo } from '@efpat/shared/agent'
import { engineCall, onAgentEvent, onEngineReconnect } from '../engine/client'
import { recordSpend } from './spend'
import { create } from 'zustand'

/** Чат в окне: лента (сборщик событий) + сведения о сессии движка. */
export interface ChatState {
  chatId: string
  builder: TranscriptBuilder
  info: SessionInfo | null
  error: string | null
  listeners: Set<() => void>
  frame: number | null
  /** открыт без показа прошлой истории (её уже показывает транскрипт) — и после перезапуска движка тоже */
  noReplay?: boolean
  /** ошибка, которую уже видели (вкладка была на экране) — «!» на вкладке по ней не горит */
  seenError?: string
  /**
   * «Ответил, не прочитано»: id элемента `turn` хода, закончившегося, пока вкладку не видели. Ставится только по живым
   * событиям — догон истории (`agent.snapshot` после перезагрузки окна) старые ответы непрочитанными не делает.
   */
  unread?: string
  /** последнее обращение к модели (запрос, начало и конец хода) — от него считается кеш промпта (chat/cacheRule.ts) */
  activeAt?: number
}

/** Последнее обращение к модели известно из прошлой переписки (вкладка после перезапуска) — если позже текущего. */
export function markActive(chatId: string, ts: number): void {
  const c = chats.get(chatId)
  if (!c || ts <= (c.activeAt ?? 0)) return
  c.activeAt = ts
  // таймер кеша на вкладке должен увидеть время сразу, а не со следующим событием
  notify(c)
}

const chats = new Map<string, ChatState>()

function notify(c: ChatState): void {
  if (c.frame !== null) return
  // события потока приходят пачками — перерисовка не чаще кадра; в скрытом окне кадров нет,
  // а состояние (строка состояния, «Чаты», карточки) должно оставаться свежим — тогда таймер
  const flush = () => {
    c.frame = null
    c.listeners.forEach((l) => l())
    useChats.getState().touch()
  }
  c.frame = document.visibilityState === 'hidden' ? window.setTimeout(flush, 100) : requestAnimationFrame(flush)
}

onAgentEvent((env: AgentEnvelope) => {
  const c = chats.get(env.sessionId)
  if (!c) return
  if (c.builder.apply(env)) {
    if (env.event.type === 'session.started' && c.info) c.info = { ...c.info, nativeId: env.event.nativeId, model: env.event.model }
    if (env.event.type === 'session.state' && c.info) c.info = { ...c.info, state: env.event.state }
    if (env.event.type === 'user.message' || env.event.type === 'turn.started') c.unread = undefined
    if (env.event.type === 'user.message' || env.event.type === 'turn.started' || env.event.type === 'turn.completed') c.activeAt = Math.max(c.activeAt ?? 0, env.ts)
    if (env.event.type === 'turn.completed') {
      const last = c.builder.items[c.builder.items.length - 1]
      if (last?.kind === 'turn') {
        c.unread = last.id
        // расход за день — тоже только по живым ходам: догон истории посчитал бы их второй раз
        recordSpend(c.info?.provider, last.costUsd)
      }
    }
    notify(c)
  }
})

// движок перезапустился — открываем сессии заново (продолжая их)
onEngineReconnect(() => {
  for (const c of chats.values()) {
    const nativeId = c.info?.nativeId
    if (!c.info) continue
    // новый движок нумерует события заново — лента сохраняется, счётчик сбрасывается
    c.builder.lastSeq = 0
    void openChat({
      chatId: c.chatId,
      provider: c.info.provider,
      accountId: c.info.accountId,
      surface: c.info.surface,
      // лента уже есть — чат по API не должен показывать историю второй раз
      replayHistory: !c.noReplay && c.builder.items.length === 0,
      cwd: c.info.cwd,
      model: c.info.model,
      mode: c.info.mode,
      effort: c.info.effort,
      origin: nativeId ? { type: 'resume', nativeId } : { type: 'new' },
    }, true)
  }
})

export function getChat(chatId: string): ChatState {
  let c = chats.get(chatId)
  if (!c) {
    c = { chatId, builder: new TranscriptBuilder(), info: null, error: null, listeners: new Set(), frame: null }
    chats.set(chatId, c)
  }
  return c
}

export function subscribeChat(chatId: string, l: () => void): () => void {
  const c = getChat(chatId)
  c.listeners.add(l)
  return () => c.listeners.delete(l)
}

/** Открыть (или переоткрыть) сессию в движке и догнать события с последнего seq. */
export async function openChat(req: OpenSessionRequest, force = false): Promise<SessionInfo> {
  const c = getChat(req.chatId)
  if (req.replayHistory === false) c.noReplay = true
  if (c.info && !force) return c.info
  try {
    c.info = await engineCall<SessionInfo>('agent.open', req)
    const snap = await engineCall<{ info: SessionInfo; events: AgentEnvelope[] }>('agent.snapshot', { chatId: req.chatId, sinceSeq: c.builder.lastSeq })
    c.info = snap.info
    for (const env of snap.events) c.builder.apply(env)
    c.error = null
  } catch (e) {
    c.error = (e as Error).message
  }
  notify(c)
  return c.info!
}

/** Ошибку или ответ агента увидели — значок на вкладках чата гаснет. */
export function markSeen(chatId: string, kind: 'error' | 'done', key: string): void {
  const c = chats.get(chatId)
  if (!c) return
  if (kind === 'error') {
    if (c.seenError === key) return
    c.seenError = key
  } else {
    if (c.unread !== key) return
    c.unread = undefined
  }
  c.listeners.forEach((l) => l())
  useChats.getState().touch()
}

export function chatIds(): string[] {
  return [...chats.keys()]
}

export function forgetChat(chatId: string): void {
  chats.delete(chatId)
  useChats.getState().touch()
}

/** Глобальное: версия (для перерисовки списков чатов) и список моделей. */
interface ChatsState {
  version: number
  models: ModelChoice[]
  touch: () => void
  loadModels: () => Promise<void>
}

export const useChats = create<ChatsState>((set, get) => ({
  version: 0,
  models: [],
  touch: () => set((s) => ({ version: s.version + 1 })),
  loadModels: async () => {
    if (get().models.length) return
    try {
      const models = await engineCall<ModelChoice[]>('agent.models')
      if (models.length) set({ models })
    } catch {
      // нет живой сессии — список появится позже
    }
  },
}))

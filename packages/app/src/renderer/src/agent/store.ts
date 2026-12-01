import { create } from 'zustand'
import type { LimitsSnapshot } from '@efpat/shared/agent'
import type { AgentPanelData, AgentPanelRequest } from '@efpat/shared/agentkit'
import { getDockApi, type PanelMeta } from '../editors/registry'
import type { ChatParams } from '../editors/chat/ChatEditor'
import type { TranscriptParams } from '../history/actions'
import { historyCall, useHistory } from '../history/client'
import { getChat, subscribeChat } from '../chat/store'
import { useApp } from '../state/app'

/** За какой сессией следит панель «Агент». */
export interface AgentFocus {
  /** id сессии Claude Code; у нового чата до первого сообщения его нет */
  sessionId: string | null
  title?: string
  /** вкладка, из которой взят фокус */
  source: 'chat' | 'transcript'
  chatId?: string
  /** транскрипт из истории: показывать всех субагентов, без окна «живых» */
  history: boolean
}

interface AgentState {
  focus: AgentFocus | null
  /** закреплено — смена вкладки фокус не меняет */
  pinned: boolean
  /** «все активные»: субагенты всех свежих сессий */
  scopeAll: boolean
  data: AgentPanelData | null
  error: string | null
  limits: LimitsSnapshot | null
  setFocus: (f: AgentFocus | null) => void
  togglePin: () => void
  toggleScope: () => void
  refresh: () => Promise<void>
}

let timer: number | undefined
let inflight = false

export const useAgent = create<AgentState>((set, get) => ({
  focus: null,
  pinned: false,
  scopeAll: false,
  data: null,
  error: null,
  limits: null,
  setFocus: (focus) => {
    const cur = get().focus
    if (cur && focus && cur.sessionId === focus.sessionId && cur.chatId === focus.chatId && cur.title === focus.title) return
    // данные чужой сессии не показываем ни мгновения
    set({ focus, data: cur?.sessionId === focus?.sessionId ? get().data : null, error: null })
    void get().refresh()
  },
  togglePin: () => {
    set((s) => ({ pinned: !s.pinned }))
    if (!get().pinned) syncFocus()
  },
  toggleScope: () => {
    set((s) => ({ scopeAll: !s.scopeAll }))
    void get().refresh()
  },
  refresh: async () => {
    const { focus, scopeAll } = get()
    window.clearTimeout(timer)
    if (!focus?.sessionId) {
      set({ data: null })
      schedule(5000)
      return
    }
    if (inflight) return
    inflight = true
    const s = useApp.getState()
    const req: AgentPanelRequest = {
      sessionId: focus.sessionId,
      title: focus.title,
      folders: s.workspace?.folders ?? [],
      scope: scopeAll ? 'all' : 'session',
      history: focus.history,
      stalledMinutes: s.settings?.agents.stalledMinutes,
      finishedWindowMinutes: s.settings?.agents.finishedWindowMinutes,
      autoCheck: s.settings?.agents.autoCheck,
    }
    try {
      const data = await historyCall<AgentPanelData>('agent.panel', req)
      // фокус успел смениться, пока шёл запрос
      if (get().focus?.sessionId === req.sessionId) set({ data, error: null })
    } catch (e) {
      set({ error: (e as Error).message })
    } finally {
      inflight = false
    }
    const d = get().data
    const busy = !!d && (d.live || d.agents.some((a) => a.status === 'running'))
    schedule(busy ? 2000 : 15000)
  },
}))

function schedule(ms: number): void {
  window.clearTimeout(timer)
  // в скрытом окне опрашивать незачем — догоним при возвращении
  timer = window.setTimeout(() => {
    if (document.visibilityState === 'visible') void useAgent.getState().refresh()
    else schedule(ms)
  }, ms)
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') void useAgent.getState().refresh()
})

// ---------------------------------------------------------------------------
// Фокус по активной вкладке. Вкладка файла или поиска фокус не сбрасывает — панель продолжает
// показывать последнюю сессию (как расширение Claude Agents при переходе в редактор).

let chatUnsub: (() => void) | null = null

function focusFromPanel(): AgentFocus | null | undefined {
  const p = getDockApi()?.activePanel?.params as (PanelMeta & Record<string, unknown>) | undefined
  if (!p) return undefined
  if (p.__type === 'chat') {
    const cp = p as unknown as ChatParams
    // панель читает журналы ~/.claude/projects: у чатов по API их нет, у доп. аккаунта Claude они в своей папке
    const mainJournal =
      (cp.provider === 'claude-subscription' && (!cp.accountId || cp.accountId === 'claude-main')) || (cp.provider === 'anthropic-api' && cp.surface === 'agent') || cp.provider === 'kimi-code'
    if (!mainJournal) return null
    const c = getChat(cp.chatId)
    const nativeId = c.info?.nativeId ?? c.builder.session?.nativeId ?? null
    return { sessionId: nativeId, title: cp.title, source: 'chat', chatId: cp.chatId, history: false }
  }
  if (p.__type === 'transcript') {
    const tp = p as unknown as TranscriptParams
    if (!tp.key.startsWith('claude:')) return null
    const live = useHistory.getState().live.some((l) => l.key === tp.key)
    return { sessionId: tp.key.slice('claude:'.length), title: tp.title, source: 'transcript', history: !live }
  }
  return undefined
}

export function syncFocus(): void {
  if (useAgent.getState().pinned) return
  const f = focusFromPanel()
  if (f === undefined) return
  chatUnsub?.()
  chatUnsub = null
  // у нового чата id сессии появляется с первым ответом — ждём его
  if (f?.source === 'chat' && f.chatId) {
    const chatId = f.chatId
    chatUnsub = subscribeChat(chatId, () => {
      const g = focusFromPanel()
      if (g && g.chatId === chatId && g.sessionId !== useAgent.getState().focus?.sessionId) useAgent.getState().setFocus(g)
    })
  }
  useAgent.getState().setFocus(f)
}

export function installAgentFocus(): void {
  const attach = () => {
    const api = getDockApi()
    if (!api) return void setTimeout(attach, 300)
    api.onDidActivePanelChange(() => syncFocus())
    syncFocus()
  }
  attach()
}

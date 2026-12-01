import { create } from 'zustand'
import type { IndexProgress, LiveSession } from '@efpat/shared/history'
import { createPortClient } from '../ports/portClient'

/** Канал к утилите history: поиск, списки сессий, транскрипты, данные пользователя. */
const client = createPortClient('history')

export function historyCall<T>(method: string, params?: unknown): Promise<T> {
  return client.call<T>(method, params)
}

interface HistoryState {
  progress: IndexProgress | null
  /** растёт при каждом обновлении индекса — списки перечитываются */
  version: number
  /** сессии, изменившиеся последними (открытые транскрипты обновляются) */
  updated: string[]
  live: LiveSession[]
  refreshLive: () => Promise<void>
}

export const useHistory = create<HistoryState>((set) => ({
  progress: null,
  version: 0,
  updated: [],
  live: [],
  refreshLive: async () => {
    try {
      set({ live: await historyCall<LiveSession[]>('live') })
    } catch {
      // утилита перезапускается
    }
  },
}))

client.on<IndexProgress>('index.progress', (p) => useHistory.setState({ progress: p }))
client.on<{ sessions: string[] }>('index.updated', (e) => useHistory.setState((s) => ({ version: s.version + 1, updated: e.sessions })))
client.onReconnect(() => useHistory.setState((s) => ({ version: s.version + 1 })))

// живые сессии Claude Code (VS Code, CLI) — раз в 5 секунд, пока окно видно
setInterval(() => {
  if (document.visibilityState === 'visible') void useHistory.getState().refreshLive()
}, 5000)
void useHistory.getState().refreshLive()

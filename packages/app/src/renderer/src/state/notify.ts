import { create } from 'zustand'

export type NoticeLevel = 'info' | 'warning' | 'error'

export interface Notice {
  id: number
  level: NoticeLevel
  text: string
  ts: number
  actions?: { label: string; run: () => void }[]
}

interface NotifyState {
  toasts: Notice[]
  /** журнал всех уведомлений — показывается в панели «Вывод» */
  log: Notice[]
  push: (n: Omit<Notice, 'id' | 'ts'>) => number
  dismiss: (id: number) => void
}

let seq = 0

export const useNotify = create<NotifyState>((set) => ({
  toasts: [],
  log: [],
  push(n) {
    const notice: Notice = { ...n, id: ++seq, ts: Date.now() }
    set((s) => ({ toasts: [...s.toasts.slice(-4), notice], log: [...s.log.slice(-499), notice] }))
    if (n.level !== 'error' && !n.actions?.length) setTimeout(() => useNotify.getState().dismiss(notice.id), 6000)
    return notice.id
  },
  dismiss(id) {
    set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }))
  },
}))

export function notify(level: NoticeLevel, text: string, actions?: Notice['actions']): number {
  return useNotify.getState().push({ level, text, actions })
}

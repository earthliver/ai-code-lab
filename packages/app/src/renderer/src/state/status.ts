import { create } from 'zustand'

/** Элемент строки состояния. Модули (git, чат, скилы, лимиты) регистрируют свои элементы. */
export interface StatusItem {
  id: string
  alignment: 'left' | 'right'
  /** чем больше, тем ближе к краю */
  priority: number
  text: string
  icon?: string
  tooltip?: string
  command?: string
  args?: unknown
  kind?: 'normal' | 'warning' | 'error' | 'accent'
}

interface StatusState {
  items: Record<string, StatusItem>
  setItem: (item: StatusItem) => void
  removeItem: (id: string) => void
  chord: string | null
  setChord: (k: string | null) => void
}

export const useStatus = create<StatusState>((set) => ({
  items: {},
  setItem: (item) => set((s) => ({ items: { ...s.items, [item.id]: item } })),
  removeItem: (id) =>
    set((s) => {
      const items = { ...s.items }
      delete items[id]
      return { items }
    }),
  chord: null,
  setChord: (chord) => set({ chord }),
}))

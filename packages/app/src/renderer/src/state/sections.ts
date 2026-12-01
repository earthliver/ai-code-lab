import { create } from 'zustand'

const KEY = 'efpat.sections.hidden'

function saved(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

/** Раздел боковой панели, каким его знает меню «Разделы панели». */
export interface KnownSection {
  /** панель, в которой раздел нарисован (id контейнера; 'agent' — вторая боковая панель) */
  scope: string
  id: string
  title: string
}

interface SectionsState {
  /**
   * Скрытые разделы боковых панелей (просьба пользователя 25.11.2026: панель «Чаты» перегружена). В отличие от
   * свёрнутых (раскладка рабочей области) — общие для всех рабочих областей: лишний раздел лишний везде.
   */
  hidden: string[]
  /** разделы на экране, включая скрытые, — из них собирается меню */
  known: KnownSection[]
  setHidden: (id: string, hidden: boolean) => void
  mount: (s: KnownSection) => void
  unmount: (id: string) => void
}

export const useSections = create<SectionsState>((set, get) => ({
  hidden: saved(),
  known: [],
  setHidden: (id, hidden) => {
    const next = hidden ? [...new Set([...get().hidden, id])] : get().hidden.filter((x) => x !== id)
    try {
      localStorage.setItem(KEY, JSON.stringify(next))
    } catch {
      // хранилище окна недоступно — выбор действует до перезапуска
    }
    set({ hidden: next })
  },
  mount: (s) =>
    set((st) => {
      const i = st.known.findIndex((k) => k.id === s.id)
      if (i < 0) return { known: [...st.known, s] }
      const cur = st.known[i]!
      if (cur.title === s.title && cur.scope === s.scope) return st
      const known = st.known.slice()
      known[i] = s
      return { known }
    }),
  unmount: (id) => set((st) => ({ known: st.known.filter((k) => k.id !== id) })),
}))

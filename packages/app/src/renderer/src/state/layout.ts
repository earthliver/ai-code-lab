import { create } from 'zustand'
import { DEFAULT_REPO_FILTER, type RepoFilter } from '../git/repoFilter'

/** Раскладка оболочки (без вкладок — их хранит dockview). Сохраняется вместе с вкладками по рабочей области. */
export interface ShellLayout {
  sidebarVisible: boolean
  sidebarWidth: number
  activeContainer: string
  secondaryVisible: boolean
  secondaryWidth: number
  panelVisible: boolean
  panelHeight: number
  panelTab: string
  collapsed: Record<string, boolean>
  /** высоты разделов боковых панелей, заданные перетаскиванием границы (px); нет — по содержимому */
  sectionSizes: Record<string, number>
  /** панель «Git»: порядок, источник и давность списка репозиториев (поиск — только на сеанс, в useGit) */
  gitFilter: Omit<RepoFilter, 'query'>
}

export const DEFAULT_LAYOUT: ShellLayout = {
  sidebarVisible: true,
  sidebarWidth: 280,
  activeContainer: 'explorer',
  secondaryVisible: false,
  secondaryWidth: 320,
  panelVisible: false,
  panelHeight: 240,
  panelTab: 'output',
  collapsed: {},
  sectionSizes: {},
  gitFilter: { sort: DEFAULT_REPO_FILTER.sort, source: DEFAULT_REPO_FILTER.source, period: DEFAULT_REPO_FILTER.period },
}

interface LayoutState extends ShellLayout {
  set: (patch: Partial<ShellLayout>) => void
  /** клик по значку панели действий: та же панель — свернуть, другая — показать её */
  toggleContainer: (id: string) => void
  showContainer: (id: string) => void
  toggleSection: (key: string) => void
  /** null — вернуть высоту по содержимому */
  setSectionSize: (key: string, px: number | null) => void
  load: (l: Partial<ShellLayout> | undefined) => void
  snapshot: () => ShellLayout
}

export const useLayout = create<LayoutState>((set, get) => ({
  ...DEFAULT_LAYOUT,
  set: (patch) => set(patch),
  toggleContainer: (id) => {
    const s = get()
    if (s.sidebarVisible && s.activeContainer === id) set({ sidebarVisible: false })
    else set({ sidebarVisible: true, activeContainer: id })
  },
  showContainer: (id) => set({ sidebarVisible: true, activeContainer: id }),
  toggleSection: (key) => set((s) => ({ collapsed: { ...s.collapsed, [key]: !s.collapsed[key] } })),
  setSectionSize: (key, px) =>
    set((s) => {
      const sectionSizes = { ...s.sectionSizes }
      if (px == null) delete sectionSizes[key]
      else sectionSizes[key] = px
      return { sectionSizes }
    }),
  // «История» вошла в панель «Чаты» — сохранённая раскладка со старым id открывает новую
  load: (l) => set({ ...DEFAULT_LAYOUT, ...(l ?? {}), ...(l?.activeContainer === 'history' ? { activeContainer: 'chats' } : {}) }),
  snapshot: () => {
    const s = get()
    return {
      sidebarVisible: s.sidebarVisible,
      sidebarWidth: s.sidebarWidth,
      activeContainer: s.activeContainer,
      secondaryVisible: s.secondaryVisible,
      secondaryWidth: s.secondaryWidth,
      panelVisible: s.panelVisible,
      panelHeight: s.panelHeight,
      panelTab: s.panelTab,
      collapsed: s.collapsed,
      sectionSizes: s.sectionSizes,
      gitFilter: s.gitFilter,
    }
  },
}))

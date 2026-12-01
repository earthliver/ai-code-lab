import { create } from 'zustand'
import type { AppInfo, AppSettings, DeepPartial, WorkspaceRecord } from '@efpat/shared'
import { invoke, onEvent } from '../ipc'
import { applyTheme, systemTheme, themeId, tokensOf, type StyleId, type ThemeKind } from '../theme/themes'
import { notify } from './notify'

interface AppState {
  info: AppInfo | null
  settings: AppSettings | null
  workspace: WorkspaceRecord | null
  recent: WorkspaceRecord[]
  themeKind: ThemeKind
  themeStyle: StyleId
  /** стиль + светлая/тёмная — имя темы Monaco, ключ перерисовки */
  themeId: string
  ready: boolean
  init: () => Promise<void>
  updateSettings: (patch: DeepPartial<AppSettings>) => Promise<void>
  refreshRecent: () => Promise<void>
}

function resolveTheme(s: AppSettings | null, kindOverride?: ThemeKind): { themeKind: ThemeKind; themeStyle: StyleId; themeId: string } {
  const t = s?.theme ?? 'dark'
  const themeKind = kindOverride ?? (t === 'system' ? systemTheme() : t)
  const themeStyle = s?.style ?? 'modern'
  return { themeKind, themeStyle, themeId: themeId(themeStyle, themeKind) }
}

function syncTheme(style: StyleId, kind: ThemeKind): void {
  applyTheme(style, kind)
  const t = tokensOf(style, kind)
  void invoke('window.setOverlay', { color: t.titlebarBg, symbolColor: t.titlebarFg }).catch(() => undefined)
}

/** «Размер шрифта интерфейса» → --fs: от него считается вся шкала кеглей (styles/workbench.css). */
function applyUiFont(s: AppSettings | null): void {
  const px = s?.ui.fontSize ?? 13
  document.documentElement.style.setProperty('--fs', `${px}px`)
}

export const useApp = create<AppState>((set, get) => {
  /** применить тему, если поменялись стиль или светлая/тёмная; кегль — всегда (дёшево) */
  const apply = (next: ReturnType<typeof resolveTheme>, s: AppSettings | null) => {
    applyUiFont(s)
    if (next.themeId !== get().themeId || !get().ready) syncTheme(next.themeStyle, next.themeKind)
    return next
  }
  return {
    info: null,
    settings: null,
    workspace: null,
    recent: [],
    themeKind: 'dark',
    themeStyle: 'modern',
    themeId: themeId('modern', 'dark'),
    ready: false,

    async init() {
      const [info, settings, workspace, recent] = await Promise.all([
        invoke('app.info'),
        invoke('settings.get'),
        invoke('workspace.current'),
        invoke('workspace.recent'),
      ])
      const theme = apply(resolveTheme(settings), settings)
      set({ info, settings, workspace, recent, ...theme, ready: true })
      onEvent('settings.changed', (s) => set({ settings: s, ...apply(resolveTheme(s), s) }))
      onEvent('workspace.changed', (w) => {
        set({ workspace: w })
        void get().refreshRecent()
      })
      onEvent('app.notice', (n) => notify(n.level, n.text))
      window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
        if (get().settings?.theme !== 'system') return
        set(apply(resolveTheme(get().settings, systemTheme()), get().settings))
      })
    },

    async updateSettings(patch) {
      try {
        const s = await invoke('settings.update', patch)
        set({ settings: s, ...apply(resolveTheme(s), s) })
      } catch (e) {
        notify('error', (e as Error).message)
      }
    },

    async refreshRecent() {
      set({ recent: await invoke('workspace.recent') })
    },
  }
})

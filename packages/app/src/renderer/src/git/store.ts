import { create } from 'zustand'
import type { GitRepoInfo, GitStatus, GitSyncProgress } from '@efpat/shared/git'
import { invoke, onEvent } from '../ipc'
import { changeCount } from './repoFilter'
import { isInside } from '../files/paths'

/** Репозитории рабочей области и их статусы. Обновляются по событию main `git.changed`. */
interface GitState {
  repos: GitRepoInfo[]
  loading: boolean
  error: string | null
  /** идущие fetch/pull/push по opId */
  ops: Record<string, GitSyncProgress>
  /** черновики сообщений коммита по репозиторию (не теряются при смене панели) */
  drafts: Record<string, string>
  /** репозиторий единой формы коммита, выбранный явно (иначе — см. activeRepo) */
  activeRoot: string | null
  /** быстрый поиск по списку репозиториев (на сеанс; порядок и фильтр — в раскладке, useLayout.gitFilter) */
  query: string
  setQuery: (query: string) => void
  load: (refresh?: boolean) => Promise<void>
  refreshRoots: (roots: string[]) => Promise<void>
  setDraft: (root: string, text: string) => void
  setActiveRoot: (root: string) => void
  /** отметить недоверенный репозиторий доверенным (F2) и перечитать список */
  trust: (root: string) => Promise<void>
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

export const useGit = create<GitState>((set, get) => ({
  repos: [],
  loading: false,
  error: null,
  ops: {},
  drafts: {},
  activeRoot: null,
  query: '',
  setQuery: (query) => set({ query }),
  load: async (refresh = false) => {
    set({ loading: true })
    try {
      set({ repos: await invoke('git.repos', { refresh }), error: null })
    } catch (e) {
      set({ error: (e as Error).message })
    } finally {
      set({ loading: false })
    }
  },
  refreshRoots: async (roots) => {
    const known = get().repos
    // новый корень (рабочая область сменилась) — перечитать список целиком
    if (roots.some((r) => !known.some((k) => same(k.root, r)))) return get().load()
    const updates = await Promise.all(
      roots.map(async (root) => {
        try {
          return { root, status: await invoke('git.status', { root }), error: undefined }
        } catch (e) {
          return { root, status: null as GitStatus | null, error: (e as Error).message }
        }
      }),
    )
    set((s) => ({
      repos: s.repos.map((r) => {
        const u = updates.find((x) => same(x.root, r.root))
        return u ? { ...r, status: u.status, error: u.error } : r
      }),
    }))
  },
  setDraft: (root, text) => set((s) => ({ drafts: { ...s.drafts, [root.toLowerCase()]: text } })),
  setActiveRoot: (root) => {
    if (get().activeRoot?.toLowerCase() !== root.toLowerCase()) set({ activeRoot: root })
  },
  trust: async (root) => {
    await invoke('git.trust', { root })
    await get().load(true)
  },
}))

/**
 * Репозиторий единой формы коммита: выбранный явно (щелчком или списком над формой); иначе тот, где лежит
 * открытый файл; иначе первый с изменениями; иначе первый.
 */
export function activeRepo(repos: GitRepoInfo[], activeRoot: string | null, editorPath: string | undefined): GitRepoInfo | undefined {
  if (activeRoot) {
    const r = repos.find((x) => same(x.root, activeRoot))
    if (r) return r
  }
  if (editorPath) {
    const r = repoOfPath(editorPath)
    if (r) return r
  }
  return repos.find((r) => changeCount(r.status) > 0) ?? repos[0]
}

export function repoInfo(root: string): GitRepoInfo | undefined {
  return useGit.getState().repos.find((r) => same(r.root, root))
}

/** Репозиторий, в котором лежит путь (самый глубокий). */
export function repoOfPath(path: string): GitRepoInfo | undefined {
  let best: GitRepoInfo | undefined
  for (const r of useGit.getState().repos) {
    if (isInside(r.root, path) && (!best || r.root.length > best.root.length)) best = r
  }
  return best
}

// подсчёт — в repoFilter.ts (там же, где поиск и порядок; модуль без окна — его проверяет тест)
export { changeCount }

let pending = new Set<string>()
let timer: number | undefined
onEvent('git.changed', ({ roots }) => {
  for (const r of roots) pending.add(r)
  window.clearTimeout(timer)
  timer = window.setTimeout(() => {
    const list = [...pending]
    pending = new Set()
    void useGit.getState().refreshRoots(list)
  }, 150)
})
onEvent('git.progress', (p) =>
  useGit.setState((s) => {
    const ops = { ...s.ops }
    if (p.done) delete ops[p.opId]
    else ops[p.opId] = p
    return { ops }
  }),
)
// вернулись в окно — статусы могли измениться в другом редакторе или терминале
window.addEventListener('focus', () => {
  const roots = useGit.getState().repos.map((r) => r.root)
  if (roots.length) void useGit.getState().refreshRoots(roots)
})

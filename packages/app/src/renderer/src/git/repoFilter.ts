// Поиск, фильтр и порядок репозиториев в панели «Git» (просьба пользователя 19.11.2026: «фильтрация по последнему
// изменению, по названию, по источнику и быстрый поиск» — в рабочей области их десятки). Чистые функции, без окна.
import type { GitRepoInfo, GitStatus } from '@efpat/shared/git'

/** Порядок: сначала с изменениями (как было) · по последнему изменению · по названию · по источнику (группами). */
export type RepoSort = 'changes' | 'recent' | 'name' | 'source'
/** Давность: любая · за сутки · за 7 дней · за 30 дней · только с незакоммиченными изменениями. */
export type RepoPeriod = 'any' | 'day' | 'week' | 'month' | 'dirty'

export interface RepoFilter {
  query: string
  sort: RepoSort
  /** '' — все источники; 'local' — без сервера; иначе хост сервера (`gitlab.example.com`) */
  source: string
  period: RepoPeriod
}

export const DEFAULT_REPO_FILTER: RepoFilter = { query: '', sort: 'changes', source: '', period: 'any' }

export const LOCAL_SOURCE = 'local'

const DAY = 86_400_000
const PERIOD_MS: Partial<Record<RepoPeriod, number>> = { day: DAY, week: 7 * DAY, month: 30 * DAY }

export const changeCount = (st: GitStatus | null): number => (st ? st.merge.length + st.staged.length + st.changes.length + st.untracked.length : 0)

/** Источник репозитория: хост сервера его удалённого или `local`. */
export const sourceOf = (r: GitRepoInfo): string => r.remote?.host.toLowerCase() ?? LOCAL_SOURCE

/** Последнее изменение: последний коммит или правка незакоммиченного файла — что позже; неизвестно — null. */
export function lastChangeOf(r: GitRepoInfo): number | null {
  const at = Math.max(r.status?.lastCommitAt ?? 0, r.status?.lastEditAt ?? 0)
  return at || null
}

/** Быстрый поиск: каждое слово запроса — в имени, пути, ветке или адресе сервера (без учёта регистра). */
export function matchesQuery(r: GitRepoInfo, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return true
  const hay = [r.name, r.root, r.status?.head ?? '', r.remote ? `${r.remote.host}/${r.remote.path}` : ''].join('\n').toLowerCase().replace(/\\/g, '/')
  return words.every((w) => hay.includes(w.replace(/\\/g, '/')))
}

function inPeriod(r: GitRepoInfo, period: RepoPeriod, now: number): boolean {
  if (period === 'any') return true
  if (period === 'dirty') return changeCount(r.status) > 0
  const at = lastChangeOf(r)
  return at !== null && now - at <= PERIOD_MS[period]!
}

const byName = (a: GitRepoInfo, b: GitRepoInfo) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) || a.root.localeCompare(b.root)

/** Порядок источников в группах: локальные первыми, серверы — по числу репозиториев, затем по имени. */
function sourceOrder(repos: GitRepoInfo[]): Map<string, number> {
  const count = new Map<string, number>()
  for (const r of repos) count.set(sourceOf(r), (count.get(sourceOf(r)) ?? 0) + 1)
  const ids = [...count.keys()].sort((a, b) => Number(b === LOCAL_SOURCE) - Number(a === LOCAL_SOURCE) || count.get(b)! - count.get(a)! || a.localeCompare(b))
  return new Map(ids.map((id, i) => [id, i]))
}

/** Отфильтровать и упорядочить. Недоверенные (без статуса) идут тем же фильтром, давность их не пропускает. */
export function filterRepos(repos: GitRepoInfo[], f: RepoFilter, now = Date.now()): GitRepoInfo[] {
  const list = repos.filter((r) => matchesQuery(r, f.query) && (!f.source || sourceOf(r) === f.source) && inPeriod(r, f.period, now))
  switch (f.sort) {
    case 'recent':
      return list.sort((a, b) => (lastChangeOf(b) ?? 0) - (lastChangeOf(a) ?? 0) || byName(a, b))
    case 'name':
      return list.sort(byName)
    case 'source': {
      const order = sourceOrder(list)
      return list.sort((a, b) => order.get(sourceOf(a))! - order.get(sourceOf(b))! || byName(a, b))
    }
    default:
      return list.sort((a, b) => Number(changeCount(b.status) > 0) - Number(changeCount(a.status) > 0) || byName(a, b))
  }
}

/** Источники для меню фильтра: локальные первыми, затем серверы по числу репозиториев. */
export function sourcesOf(repos: GitRepoInfo[]): Array<{ id: string; count: number; kind?: 'gitlab' | 'github' }> {
  const order = sourceOrder(repos)
  return [...order.keys()].map((id) => ({
    id,
    count: repos.filter((r) => sourceOf(r) === id).length,
    ...(id === LOCAL_SOURCE ? {} : { kind: repos.find((r) => sourceOf(r) === id)?.remote?.kind }),
  }))
}

/** Включён ли какой-нибудь фильтр (порядок фильтром не считается). */
export const isFiltered = (f: RepoFilter): boolean => !!f.query.trim() || !!f.source || f.period !== 'any'

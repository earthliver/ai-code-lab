import { openEditor } from '../editors/registry'
import { scrollToTop } from '../workbench/scroll'

/** «Аккаунты» на разделе «Git-серверы». */
export function openGitServers(): void {
  openEditor('accounts', {})
  setTimeout(() => {
    const el = document.getElementById('git-servers')
    if (el) scrollToTop(el, { offset: 8 })
  }, 150)
}

export type ForgeProjectTab = 'files' | 'mrs' | 'branches' | 'commits' | 'pipelines'

export interface ForgeProjectParams {
  conn: string
  project: string
  tab?: ForgeProjectTab
  /** когда просили вкладку: повторный запрос той же вкладки тоже переключает на неё */
  tabAt?: number
}

export interface ForgeMrParams {
  conn: string
  project: string
  number: number
  /** заголовок для вкладки (короткий, обновляется при загрузке) */
  title?: string
}

/** Файл с сервера (только чтение): версия — SHA ветки, branch — подпись и адрес в браузере. */
export interface ForgeFileParams {
  conn: string
  project: string
  ref: string
  path: string
  branch?: string
  mode?: 'source' | 'preview'
}

/** Вкладка проекта на сервере: файлы, запросы на слияние, ветки, коммиты, пайплайны. */
export function openForgeProject(conn: string, project: string, tab: ForgeProjectTab = 'mrs'): void {
  const panel = openEditor('forge-project', { conn, project, tab } satisfies ForgeProjectParams)
  // вкладка уже открыта — openEditor её параметры не меняет, переключаем внутреннюю вкладку сами
  panel?.api.updateParameters({ tab, tabAt: Date.now() } satisfies Partial<ForgeProjectParams>)
}

/** Вкладка файла с сервера. */
export function openForgeFile(p: ForgeFileParams): void {
  openEditor('forge-file', p)
}

/** Вкладка запроса на слияние. */
export function openForgeMr(conn: string, project: string, number: number, title?: string): void {
  openEditor('forge-mr', { conn, project, number, ...(title ? { title: title.slice(0, 80) } : {}) } satisfies ForgeMrParams)
}

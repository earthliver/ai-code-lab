/**
 * Внешние Git-серверы (GitLab, GitHub): подключения, проекты, запросы на слияние, ветки, коммиты, пайплайны.
 * Общие типы для main (`@efpat/git/forge`) и окна. Токены в окно не попадают — только подсказка и права.
 */

export type ForgeKind = 'gitlab' | 'github'

export const FORGE_KINDS: ForgeKind[] = ['gitlab', 'github']

/** Подключение для окна: без токена. */
export interface ForgeConnectionInfo {
  id: string
  kind: ForgeKind
  /** адрес сервера: https://gitlab.example.com, https://github.com, https://ghe.example.com */
  baseUrl: string
  /** адрес API: …/api/v4, https://api.github.com, …/api/v3 */
  apiUrl: string
  /** хост веб-страниц и https-клонов */
  webHost: string
  /** хосты ssh-клонов (из ответа сервера: у GitLab ssh-хост бывает другим) */
  sshHosts: string[]
  /** начало и конец токена: «glpat-…a1b2» */
  hint: string
  user?: { username: string; name: string }
  /** права токена; null — неизвестны (fine-grained токен GitHub, старый GitLab) */
  scopes?: string[] | null
  /** срок действия токена (ISO-дата); null — бессрочный или неизвестен */
  expiresAt?: string | null
  /** можно ли писать (комментарии, слияние): GitLab `api`, GitHub classic `repo`; неизвестно — true, сервер ответит */
  canWrite: boolean
  serverVersion?: string
  lastCheckAt?: number
  lastCheckOk?: boolean
  error?: string
}

/** Что сохранить: новое подключение (id нет) или замена токена/адреса существующего. */
export interface ForgeConnectionInput {
  id?: string
  kind: ForgeKind
  baseUrl: string
  token?: string
}

export interface ForgeUser {
  username: string
  name: string
}

export interface ForgeProject {
  /** GitLab — полный путь `group/sub/proj`, GitHub — `owner/repo` */
  fullPath: string
  name: string
  description?: string
  webUrl: string
  sshUrl: string
  httpUrl: string
  defaultBranch: string
  lastActivityAt?: string
  archived?: boolean
  /** способы слияния, разрешённые в проекте */
  mergeMethods: ('merge' | 'squash' | 'rebase')[]
  /** squash по умолчанию: never | always | default_on | default_off (GitLab), GitHub — по разрешённым способам */
  squashDefault: 'never' | 'always' | 'on' | 'off'
  /** удалять ветку после слияния по умолчанию */
  removeSourceDefault: boolean
}

export interface ForgePage<T> {
  items: T[]
  /** следующая страница; нет — последняя */
  next?: number
  /** ответ обрезан пределом (страниц, размера) */
  truncated?: boolean
}

export type PipelineStatus = 'running' | 'pending' | 'success' | 'failed' | 'canceled' | 'skipped' | 'manual' | 'neutral'

export type ForgeMrState = 'opened' | 'closed' | 'merged' | 'locked'

export interface ForgeMr {
  /** номер: !12 у GitLab (iid), #12 у GitHub */
  number: number
  title: string
  state: ForgeMrState
  draft: boolean
  author: ForgeUser
  source: string
  target: string
  /** ветка из чужого форка */
  fromFork: boolean
  createdAt: string
  updatedAt: string
  webUrl: string
  pipeline?: PipelineStatus
  comments?: number
}

/** Почему нельзя слить — коды, окно показывает их по-русски. */
export type ForgeMergeBlocker = 'conflict' | 'draft' | 'ci_failed' | 'ci_running' | 'not_approved' | 'discussions' | 'need_rebase' | 'no_permission' | 'not_open' | 'checking' | 'other'

export interface ForgeMrDetail extends ForgeMr {
  description: string
  headSha: string
  /** база сравнения (merge base): левая сторона диффа */
  baseSha: string
  /** вершина целевой ветки на момент ответа */
  targetSha?: string
  mergeable: 'yes' | 'no' | 'checking'
  blockers: ForgeMergeBlocker[]
  /** сырое состояние сервера для подсказки (detailed_merge_status, mergeable_state) */
  rawStatus?: string
  canMerge: boolean
  approvedBy: ForgeUser[]
  reviewers: ForgeUser[]
  labels: string[]
  mergedBy?: ForgeUser
  mergedAt?: string
  /** умолчания проекта для кнопки «Слить» */
  mergeMethods: ('merge' | 'squash' | 'rebase')[]
  squashDefault: 'never' | 'always' | 'on' | 'off'
  removeSourceDefault: boolean
}

export interface ForgeNote {
  id: string
  author: ForgeUser
  body: string
  createdAt: string
  /** служебная запись сервера («добавил коммит», «сменил метку») */
  system: boolean
  /** обсуждение (GitLab discussion) */
  thread?: string
  resolved?: boolean
  /** строчный комментарий к диффу */
  position?: { path: string; line?: number }
}

export interface ForgeFileDiff {
  oldPath: string
  newPath: string
  status: 'added' | 'deleted' | 'renamed' | 'modified'
  binary: boolean
  /** патч не пришёл: файл слишком большой */
  tooLarge: boolean
  /** unified diff одного файла (без заголовков `diff --git`) */
  patch?: string
  additions?: number
  deletions?: number
}

export interface ForgeBranch {
  name: string
  isDefault: boolean
  protected: boolean
  merged?: boolean
  sha: string
  title: string
  author: string
  date: string
  /** открытый MR из этой ветки */
  mrNumber?: number
}

export interface ForgeCommit {
  sha: string
  title: string
  message?: string
  author: string
  email?: string
  date: string
  webUrl: string
  parents?: string[]
}

export interface ForgeCompare {
  ahead: number
  behind: number
  commits: ForgeCommit[]
  files: ForgeFileDiff[]
  truncated?: boolean
}

export interface ForgePush {
  actor: string
  ref: string
  kind: 'push' | 'force_push' | 'create' | 'delete'
  before?: string
  after?: string
  count?: number
  title?: string
  at: string
}

export interface ForgePipeline {
  id: number
  status: PipelineStatus
  ref: string
  sha: string
  /** push, merge_request_event, schedule… */
  event?: string
  name?: string
  createdAt: string
  durationSec?: number
  webUrl: string
}

export interface ForgeJob {
  id: number
  name: string
  stage?: string
  status: PipelineStatus
  durationSec?: number
  allowFailure?: boolean
  webUrl: string
  /** журнал можно показать в приложении (GitLab); у GitHub — только ссылка */
  hasLog: boolean
}

/** Запись папки репозитория на сервере. */
export interface ForgeTreeEntry {
  name: string
  /** путь от корня репозитория, через `/` */
  path: string
  type: 'dir' | 'file' | 'symlink' | 'submodule'
  /** байты (GitHub; GitLab размер в списке не отдаёт) */
  size?: number
}

/** Ссылка на проект в канале: подключение + путь проекта. */
export interface ForgeRef {
  conn: string
  project: string
}

/** Права токена по шаблону сервера: что нужно, чтобы работали чтение и запись. */
export const FORGE_SCOPES: Record<ForgeKind, { read: string[]; write: string[] }> = {
  gitlab: { read: ['read_api'], write: ['api'] },
  github: { read: ['repo'], write: ['repo'] },
}

/** Проверки параметров каналов (zod в contract.ts берёт их же). */
export const FORGE_CONN_RE = /^[a-z0-9-]{1,40}$/
/** путь проекта: сегменты из букв, цифр, `_.-`; сегментов «.» и «..» нет */
export const FORGE_PROJECT_RE = /^(?!(?:.*\/)?\.{1,2}(?:\/|$))[\w.-]+(\/[\w.-]+)+$/
export const FORGE_SHA_RE = /^[0-9a-f]{7,64}$/i

/**
 * Путь файла или папки в репозитории: относительный, через `/`, без пустых сегментов, «.» и «..», без `\` и
 * управляющих символов. Иначе путь в адресе API (GitHub кодирует его по сегментам) свернётся в чужой адрес.
 */
export function isForgeFilePath(p: string): boolean {
  if (!p || p.length > 1000 || p.includes('\\') || /[\u0000-\u001f\u007f]/.test(p)) return false
  return p.split('/').every((s) => s !== '' && s !== '.' && s !== '..')
}

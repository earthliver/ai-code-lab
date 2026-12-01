/** Типы модуля Git, общие для main (пакет @efpat/git) и окна. */

export type GitChangeKind = 'modified' | 'added' | 'deleted' | 'renamed' | 'copied' | 'typechange' | 'untracked' | 'conflict'

export interface GitFileChange {
  /** путь от корня репозитория, прямые слэши */
  path: string
  /** абсолютный путь (Windows) */
  abs: string
  /** прежнее имя при переименовании/копировании */
  orig?: string
  kind: GitChangeKind
  /** буква для списка: M A D R C T U ? */
  letter: string
  /** у конфликта — пара XY (UU, AA, DU…) */
  conflict?: string
}

export type GitRepoState = 'merging' | 'rebasing' | 'cherry-picking' | 'reverting' | null

export interface GitStatus {
  root: string
  /** имя ветки; null — отсоединённый HEAD */
  head: string | null
  /** коммит HEAD; null — репозиторий без коммитов */
  oid: string | null
  upstream?: string
  ahead: number
  behind: number
  stash: number
  state: GitRepoState
  merge: GitFileChange[]
  staged: GitFileChange[]
  changes: GitFileChange[]
  untracked: GitFileChange[]
  updatedAt: number
  /** время коммита HEAD (мс, дата коммиттера); нет — коммитов нет или git не ответил */
  lastCommitAt?: number
  /** самая свежая правка среди незакоммиченных файлов (мс, время изменения на диске); нет — изменений нет */
  lastEditAt?: number
}

export interface GitRepoInfo {
  root: string
  /** имя для списка: папка репозитория */
  name: string
  status: GitStatus | null
  error?: string
  /** .git/config содержит исполняемые ключи и репозиторий не отмечен доверенным — git на нём не запускается (F2) */
  unsafe?: boolean
  /** какие именно ключи вызвали недоверие (core.sshCommand, filter.lfs.process, …) */
  unsafeReasons?: string[]
  /** удалённый на сервере (метка «внешний»); нет — репозиторий локальный или его удалённые — папки на диске */
  remote?: GitRemoteInfo
}

/** Удалённый репозиторий на внешнем сервере (GitLab, GitHub, любой git по сети). */
export interface GitRemoteInfo {
  /** имя удалённого: origin, upstream… */
  name: string
  /** адрес без пароля и токена — можно показывать */
  url: string
  host: string
  port?: number
  /** путь проекта на сервере: `group/project` */
  path: string
  protocol: 'ssh' | 'https' | 'http' | 'git'
  /** вид сервера: по подключению в «Аккаунтах», иначе по имени хоста; неизвестно — нет */
  kind?: 'gitlab' | 'github'
  /** подключение «Git-серверы», к которому относится хост (есть — работают MR, ветки, пайплайны) */
  connectionId?: string
  /** сколько ещё удалённых у репозитория */
  others: number
}

export interface GitCommit {
  hash: string
  parents: string[]
  author: string
  email: string
  /** мс */
  date: number
  refs: string[]
  subject: string
}

/** Строка графа истории: колонка коммита и линии к следующей строке. */
export interface GraphRow {
  /** колонка точки коммита */
  lane: number
  /** число колонок, занятых в этой строке */
  width: number
  /** линии из верхней половины строки (колонка сверху → колонка точки или та же) */
  up: { from: number; to: number }[]
  /** линии в нижнюю половину строки (колонка точки или сквозная → колонка снизу) */
  down: { from: number; to: number }[]
  color: number
}

export interface GitBranch {
  /** refs/heads/main → main, refs/remotes/origin/x → origin/x */
  name: string
  remote: boolean
  current: boolean
  short: string
  upstream?: string
  /** «[ahead 1, behind 2]» из for-each-ref */
  track?: string
  date: number
}

export interface GitSyncProgress {
  opId: string
  root: string
  op: 'fetch' | 'pull' | 'push' | 'clone'
  text: string
  done?: boolean
  error?: string
}

/** Что сравнивать во вкладке диффа: «INDEX», «HEAD», хеш коммита или рабочая копия. */
export type GitRef = 'WORKTREE' | 'INDEX' | 'HEAD' | string

export interface GitShowResult {
  text: string
  /** файла в этой версии нет (добавлен/удалён) */
  missing: boolean
  binary: boolean
  encoding: string
}

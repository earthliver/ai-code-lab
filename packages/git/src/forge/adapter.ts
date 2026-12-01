import type { ForgeCompare, ForgeBranch, ForgeCommit, ForgeFileDiff, ForgeJob, ForgeMr, ForgeMrDetail, ForgeMrState, ForgeNote, ForgePage, ForgePipeline, ForgeProject, ForgePush, ForgeTreeEntry, ForgeUser } from '@efpat/shared/forge'

/** Итог проверки токена. */
export interface ForgeCheck {
  user: ForgeUser
  /** null — права неизвестны (fine-grained токен GitHub, старый GitLab) */
  scopes: string[] | null
  expiresAt: string | null
  canWrite: boolean
  version?: string
  /** хосты ssh-клонов этого сервера */
  sshHosts: string[]
}

export type MrScope = 'all' | 'mine' | 'assigned' | 'review'

export interface MrListQuery {
  state: ForgeMrState | 'all'
  scope: MrScope
  search?: string
  page?: number
}

export interface MergeRequest {
  number: number
  sha: string
  method: 'merge' | 'squash' | 'rebase'
  removeSource: boolean
}

/**
 * Комментарий к строке диффа запроса. side 'new' — строка новой версии (добавленная или контекст; у контекста GitLab
 * требует ещё oldLine), 'old' — удалённая строка старой версии. SHA — из запроса, перечитанного перед отправкой.
 */
export interface LineNoteRequest {
  number: number
  body: string
  path: string
  oldPath: string
  side: 'new' | 'old'
  line: number
  oldLine?: number
  headSha: string
  baseSha: string
  /** GitLab: diff_refs.start_sha (у нас — targetSha) */
  startSha?: string
}

/** Один сервер (GitLab или GitHub) за общим видом. Проект — полный путь (`group/sub/proj`, `owner/repo`). */
export interface ForgeAdapter {
  check(signal?: AbortSignal): Promise<ForgeCheck>
  projects(o: { search?: string; page?: number }): Promise<ForgePage<ForgeProject>>
  project(path: string): Promise<ForgeProject>

  mrs(path: string, q: MrListQuery): Promise<ForgePage<ForgeMr>>
  mr(path: string, number: number): Promise<ForgeMrDetail>
  notes(path: string, number: number): Promise<ForgeNote[]>
  addNote(path: string, number: number, body: string): Promise<ForgeNote>
  addLineNote(path: string, req: LineNoteRequest): Promise<ForgeNote>
  files(path: string, number: number): Promise<{ files: ForgeFileDiff[]; truncated: boolean }>
  merge(path: string, req: MergeRequest): Promise<{ sha?: string }>
  /** файл в версии (для «Сравнить рядом»); null — файла в этой версии нет */
  file(path: string, ref: string, file: string): Promise<{ text: string } | null>
  /** папка репозитория в версии ref ('' — корень): папки первыми, по имени; null — такой папки нет */
  tree(path: string, ref: string, dir: string): Promise<{ entries: ForgeTreeEntry[]; truncated: boolean } | null>

  branches(path: string, o: { search?: string }): Promise<ForgePage<ForgeBranch>>
  commits(path: string, o: { ref?: string; page?: number }): Promise<ForgePage<ForgeCommit>>
  commit(path: string, sha: string): Promise<{ commit: ForgeCommit; files: ForgeFileDiff[]; truncated: boolean }>
  compare(path: string, base: string, head: string): Promise<ForgeCompare>
  pushes(path: string): Promise<ForgePush[]>

  pipelines(path: string, o: { ref?: string; mr?: number; sha?: string; page?: number }): Promise<ForgePage<ForgePipeline>>
  jobs(path: string, pipelineId: number): Promise<ForgeJob[]>
  /** журнал джоба (хвост, без управляющих последовательностей); у GitHub — null (только в браузере) */
  jobLog(path: string, jobId: number): Promise<{ text: string; truncated: boolean } | null>
}

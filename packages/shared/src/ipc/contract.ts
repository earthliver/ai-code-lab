import { z } from 'zod'
import type { AppSettings, DeepPartial } from '../settings'
import type { EventChannel, InvokeChannel } from './channels'
import type { AccountInfo, AccountInput, AccountPatch, NetCheck } from '../accounts'
import type { ProjectPrompts } from '../prompts'
import { PROVIDER_KINDS } from '../agent/events'
import type { VpnState } from '../vpn'
import type { GitBranch, GitCommit, GitFileChange, GitRepoInfo, GitShowResult, GitStatus, GitSyncProgress, GraphRow } from '../git'
import { FORGE_CONN_RE, FORGE_PROJECT_RE, FORGE_SHA_RE, isForgeFilePath } from '../forge'
import type { ForgeBranch, ForgeCommit, ForgeCompare, ForgeConnectionInfo, ForgeFileDiff, ForgeJob, ForgeKind, ForgeMr, ForgeMrDetail, ForgeMrState, ForgeNote, ForgePage, ForgePipeline, ForgeProject, ForgePush, ForgeTreeEntry } from '../forge'

const Root = z.string().min(1).max(1000)
const Paths = z.array(z.string().min(1).max(2000)).max(5000)
// внешние Git-серверы: подключение, путь проекта, коммит, ветка по правилам git (не с «-», без «..», управляющих и ~^:?*[\)
const Conn = z.string().regex(FORGE_CONN_RE)
const Project = z.string().max(300).regex(FORGE_PROJECT_RE)
const Sha = z.string().regex(FORGE_SHA_RE)
/** путь в репозитории: без «.», «..», пустых сегментов и `\\` */
const RepoPath = z.string().min(1).max(1000).refine(isForgeFilePath, 'bad path')
const Num = z.number().int().positive().max(1_000_000_000)
const Page = z.number().int().positive().max(1000).optional()
// eslint-disable-next-line no-control-regex
const GitRefName = z.string().min(1).max(250).regex(/^(?!-)(?!\/)(?!.*\.\.)(?!.*\/\/)(?!.*@\{)[^\x00-\x20\x7f~^:?*[\\]+$/).refine((s) => !s.endsWith('/') && !s.endsWith('.') && !s.endsWith('.lock'))
const ForgeAt = { conn: Conn, project: Project }

export interface WorkspaceRecord {
  id: string
  name: string
  folders: string[]
  lastOpened: number
}

export type FileEncoding = 'utf8' | 'utf8bom' | 'utf16le' | 'utf16be' | 'windows1251' | 'windows1252' | 'cp866' | 'koi8r' | 'iso88591'
export type FileEol = 'CRLF' | 'LF'

export interface DirEntryInfo {
  name: string
  path: string
  kind: 'file' | 'dir' | 'symlink'
}

export interface TextFileInfo {
  path: string
  text: string
  encoding: FileEncoding
  eol: FileEol
  mixedEol: boolean
  etag: string
  size: number
  binary: boolean
  readOnly: boolean
  truncated: boolean
}

export type WriteTextResult = { ok: true; etag: string } | { ok: false; conflict: { etag: string; size: number } }

export interface FileStatInfo {
  exists: boolean
  kind?: 'file' | 'dir'
  size?: number
  mtimeMs?: number
  etag?: string
}

export interface AppInfo {
  versions: { app: string; electron: string; chrome: string; node: string }
  paths: { config: string; local: string; home: string }
  platform: string
  dev: boolean
}

/** Схемы запросов: main проверяет каждый вызов из окна. */
export const InvokeSchemas = {
  'app.info': z.undefined(),
  'settings.get': z.undefined(),
  'settings.update': z.record(z.string(), z.unknown()),
  'workspace.current': z.undefined(),
  'workspace.recent': z.undefined(),
  'workspace.open': z.object({ folders: z.array(z.string().min(1)).max(50), newWindow: z.boolean().optional() }),
  'workspace.pickFolders': z.object({ add: z.boolean() }),
  'workspace.removeFolder': z.object({ folder: z.string().min(1) }),
  'layout.load': z.object({ workspaceId: z.string().min(1) }),
  'layout.save': z.object({ workspaceId: z.string().min(1), data: z.unknown() }),
  'window.zoom': z.object({ delta: z.number().optional(), reset: z.boolean().optional() }),
  'window.reload': z.undefined(),
  'window.toggleDevTools': z.undefined(),
  'window.setOverlay': z.object({ color: z.string(), symbolColor: z.string() }),
  'window.flash': z.object({ on: z.boolean() }),
  'window.attention': z.object({ chatId: z.string().min(1).max(200), title: z.string().max(300), body: z.string().max(1000) }),
  'window.edit': z.object({ action: z.enum(['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll']) }),
  'app.quit': z.undefined(),
  'app.relaunch': z.undefined(),
  'app.openLogs': z.undefined(),
  'fs.listDir': z.object({ path: z.string().min(1), root: z.string().min(1) }),
  'fs.readText': z.object({ path: z.string().min(1), encoding: z.enum(['utf8', 'utf8bom', 'utf16le', 'utf16be', 'windows1251', 'windows1252', 'cp866', 'koi8r', 'iso88591']).optional() }),
  'fs.writeText': z.object({
    path: z.string().min(1),
    text: z.string(),
    encoding: z.enum(['utf8', 'utf8bom', 'utf16le', 'utf16be', 'windows1251', 'windows1252', 'cp866', 'koi8r', 'iso88591']),
    eol: z.enum(['CRLF', 'LF']),
    expectedEtag: z.string().optional(),
    force: z.boolean().optional(),
  }),
  'fs.stat': z.object({ path: z.string().min(1) }),
  'fs.create': z.object({ path: z.string().min(1), kind: z.enum(['file', 'dir']) }),
  'fs.rename': z.object({ from: z.string().min(1), to: z.string().min(1) }),
  'fs.trash': z.object({ path: z.string().min(1) }),
  'fs.index': z.object({ refresh: z.boolean().optional(), root: z.string().min(1).optional() }),
  'fs.openExternal': z.object({ path: z.string().min(1), trusted: z.boolean().optional() }),
  'fs.openWith': z.object({ path: z.string().min(1) }),
  'preview.register': z.object({ root: z.string().min(1), allowExternal: z.boolean() }),
  'dialog.pickFolder': z.object({ title: z.string().optional(), defaultPath: z.string().optional() }),
  'dialog.saveText': z.object({ title: z.string().optional(), defaultName: z.string().max(200), text: z.string().max(50_000_000), ext: z.string().max(10) }),
  'dialog.openText': z.object({
    title: z.string().max(200).optional(),
    ext: z
      .array(z.string().regex(/^[a-z0-9]{1,10}$/))
      .min(1)
      .max(5),
    maxBytes: z.number().int().min(1).max(20_000_000),
  }),
  'shell.openExternal': z.object({ url: z.string() }),
  'shell.showItemInFolder': z.object({ path: z.string().min(1) }),
  'shell.openTerminal': z.object({ cwd: z.string().min(1) }),
  'git.repos': z.object({ refresh: z.boolean().optional() }),
  'git.status': z.object({ root: Root }),
  'git.stage': z.object({ root: Root, paths: Paths }),
  'git.unstage': z.object({ root: Root, paths: Paths }),
  'git.discard': z.object({ root: Root, paths: Paths, untracked: Paths.optional() }),
  'git.commit': z.object({ root: Root, message: z.string().max(100_000), amend: z.boolean().optional(), signoff: z.boolean().optional() }),
  'git.lastMessage': z.object({ root: Root }),
  'git.show': z.object({ root: Root, ref: z.string().min(1).max(60), path: z.string().min(1).max(2000) }),
  'git.log': z.object({
    root: Root,
    path: z.string().max(2000).optional(),
    max: z.number().int().min(1).max(5000).optional(),
    skip: z.number().int().min(0).optional(),
    all: z.boolean().optional(),
  }),
  'git.commitFiles': z.object({ root: Root, hash: z.string().min(4).max(40) }),
  'git.branches': z.object({ root: Root }),
  'git.checkout': z.object({
    root: Root,
    branch: z.string().min(1).max(250),
    create: z.boolean().optional(),
    from: z.string().max(250).optional(),
    track: z.boolean().optional(),
  }),
  'git.sync': z.object({ root: Root, op: z.enum(['fetch', 'pull', 'push']), opId: z.string().min(1).max(100) }),
  'git.cancel': z.object({ opId: z.string().min(1).max(100) }),
  'git.stagedDiff': z.object({ root: Root }),
  'git.trust': z.object({ root: Root }),
  'git.clone': z.object({ url: z.string().min(1).max(2000), parent: Root, name: z.string().min(1).max(200), opId: z.string().min(1).max(100) }),
  'git.worktreeAdd': z.object({ root: Root, branch: z.string().min(1).max(200) }),
  'git.worktreeRemove': z.object({ root: Root, path: Root, deleteBranch: z.string().min(1).max(200).optional() }),
  'trust.folder': z.object({ path: z.string().min(1).max(1000) }),
  'prompts.project': z.object({ root: z.string().min(1).max(1000) }),
  'forge.connections.list': z.undefined(),
  'forge.connections.save': z.object({ id: Conn.optional(), kind: z.enum(['gitlab', 'github']), baseUrl: z.string().min(1).max(500), token: z.string().min(1).max(400).optional() }),
  'forge.connections.test': z.object({ id: Conn }),
  'forge.connections.remove': z.object({ id: Conn }),
  'forge.projects': z.object({ conn: Conn, search: z.string().max(200).optional(), page: Page }),
  'forge.project': z.object({ ...ForgeAt, refresh: z.boolean().optional() }),
  'forge.mrs': z.object({ ...ForgeAt, state: z.enum(['opened', 'closed', 'merged', 'locked', 'all']), scope: z.enum(['all', 'mine', 'assigned', 'review']), search: z.string().max(200).optional(), page: Page, refresh: z.boolean().optional() }),
  'forge.mr': z.object({ ...ForgeAt, number: Num, refresh: z.boolean().optional() }),
  'forge.mr.notes': z.object({ ...ForgeAt, number: Num }),
  'forge.mr.addNote': z.object({ ...ForgeAt, number: Num, body: z.string().min(1).max(65536) }),
  'forge.mr.addLineNote': z.object({
    ...ForgeAt,
    number: Num,
    sha: Sha,
    path: RepoPath,
    oldPath: RepoPath,
    side: z.enum(['new', 'old']),
    line: Num,
    oldLine: Num.optional(),
    body: z.string().min(1).max(65536),
  }),
  'forge.mr.files': z.object({ ...ForgeAt, number: Num }),
  'forge.mr.merge': z.object({ ...ForgeAt, number: Num, sha: Sha, method: z.enum(['merge', 'squash', 'rebase']), removeSource: z.boolean() }),
  'forge.file': z.object({ ...ForgeAt, ref: Sha, path: RepoPath }),
  'forge.tree': z.object({ ...ForgeAt, ref: Sha, path: z.union([z.literal(''), RepoPath]), refresh: z.boolean().optional() }),
  'forge.branches': z.object({ ...ForgeAt, search: z.string().max(200).optional(), refresh: z.boolean().optional() }),
  'forge.commits': z.object({ ...ForgeAt, ref: GitRefName.optional(), page: Page }),
  'forge.commit': z.object({ ...ForgeAt, sha: Sha }),
  'forge.compare': z.object({ ...ForgeAt, base: GitRefName, head: GitRefName }),
  'forge.pushes': z.object({ ...ForgeAt, refresh: z.boolean().optional() }),
  'forge.pipelines': z.object({ ...ForgeAt, ref: GitRefName.optional(), mr: Num.optional(), sha: Sha.optional(), page: Page, refresh: z.boolean().optional() }),
  'forge.jobs': z.object({ ...ForgeAt, pipelineId: Num }),
  'forge.jobLog': z.object({ ...ForgeAt, jobId: Num }),
  'accounts.list': z.undefined(),
  'accounts.add': z.object({
    provider: z.enum(PROVIDER_KINDS),
    label: z.string().max(80).optional(),
    baseUrl: z.string().max(500).optional(),
    model: z.string().max(120).optional(),
    agentMode: z.boolean().optional(),
  }),
  'accounts.update': z.object({
    id: z.string().min(1).max(64),
    patch: z.object({
      label: z.string().max(80).optional(),
      baseUrl: z.string().max(500).optional(),
      model: z.string().max(120).optional(),
      agentMode: z.boolean().optional(),
    }),
  }),
  'accounts.remove': z.object({ id: z.string().min(1).max(64) }),
  'accounts.setKey': z.object({ id: z.string().min(1).max(64), key: z.string().max(600) }),
  'net.check': z.object({ hosts: z.array(z.string().max(200)).max(10).optional() }),
  'vpn.state': z.undefined(),
  'vpn.check': z.undefined(),
} satisfies Record<InvokeChannel, z.ZodType>

export interface InvokeMap {
  'app.info': { req: void; res: AppInfo }
  'settings.get': { req: void; res: AppSettings }
  'settings.update': { req: DeepPartial<AppSettings>; res: AppSettings }
  'workspace.current': { req: void; res: WorkspaceRecord | null }
  'workspace.recent': { req: void; res: WorkspaceRecord[] }
  'workspace.open': { req: { folders: string[]; newWindow?: boolean }; res: WorkspaceRecord }
  'workspace.pickFolders': { req: { add: boolean }; res: WorkspaceRecord | null }
  'workspace.removeFolder': { req: { folder: string }; res: WorkspaceRecord | null }
  'layout.load': { req: { workspaceId: string }; res: unknown }
  'layout.save': { req: { workspaceId: string; data: unknown }; res: void }
  'window.zoom': { req: { delta?: number; reset?: boolean }; res: number }
  'window.reload': { req: void; res: void }
  'window.toggleDevTools': { req: void; res: void }
  'window.setOverlay': { req: { color: string; symbolColor: string }; res: void }
  /** мигать кнопкой окна на панели задач (окно в фоне — чат ждёт); гаснет при фокусе окна */
  'window.flash': { req: { on: boolean }; res: void }
  /** чат ждёт разрешения, ответа или одобрения плана, а окно не на виду: мигание и уведомление Windows */
  'window.attention': { req: { chatId: string; title: string; body: string }; res: void }
  'window.edit': { req: { action: 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll' }; res: void }
  'app.quit': { req: void; res: void }
  'app.relaunch': { req: void; res: void }
  'app.openLogs': { req: void; res: void }
  'fs.listDir': { req: { path: string; root: string }; res: DirEntryInfo[] }
  'fs.readText': { req: { path: string; encoding?: FileEncoding }; res: TextFileInfo }
  'fs.writeText': {
    req: { path: string; text: string; encoding: FileEncoding; eol: FileEol; expectedEtag?: string; force?: boolean }
    res: WriteTextResult
  }
  'fs.stat': { req: { path: string }; res: FileStatInfo }
  'fs.create': { req: { path: string; kind: 'file' | 'dir' }; res: void }
  'fs.rename': { req: { from: string; to: string }; res: void }
  'fs.trash': { req: { path: string }; res: void }
  'fs.index': { req: { refresh?: boolean; /** папка (рабочая папка чата); без неё — папки рабочей области */ root?: string }; res: { files: { path: string; rel: string }[]; truncated: boolean } }
  /**
   * trusted — открыть просит сам человек из проводника. Без него вызов считается пришедшим из недоверенного текста
   * (ссылка в ответе модели или чужом документе; кнопка на вкладке, которую такая ссылка могла открыть) и проверяется
   * строже (openPolicy.ts).
   */
  'fs.openExternal': { req: { path: string; trusted?: boolean }; res: void }
  /** системное окно «Открыть с помощью…» (выбор программы для файла) */
  'fs.openWith': { req: { path: string }; res: void }
  'preview.register': { req: { root: string; allowExternal: boolean }; res: { token: string; origin: string } }
  'dialog.pickFolder': { req: { title?: string; defaultPath?: string }; res: string | null }
  'dialog.saveText': { req: { title?: string; defaultName: string; text: string; ext: string }; res: string | null }
  /** текстовый файл, выбранный в окне Windows; больше maxBytes — ошибка FILE_TOO_BIG */
  'dialog.openText': { req: { title?: string; ext: string[]; maxBytes: number }; res: { name: string; text: string } | null }
  'shell.openExternal': { req: { url: string }; res: { opened: boolean; reason?: string } }
  'shell.showItemInFolder': { req: { path: string }; res: void }
  'shell.openTerminal': { req: { cwd: string }; res: void }
  'git.repos': { req: { refresh?: boolean }; res: GitRepoInfo[] }
  'git.status': { req: { root: string }; res: GitStatus }
  'git.stage': { req: { root: string; paths: string[] }; res: void }
  'git.unstage': { req: { root: string; paths: string[] }; res: void }
  'git.discard': { req: { root: string; paths: string[]; untracked?: string[] }; res: void }
  'git.commit': { req: { root: string; message: string; amend?: boolean; signoff?: boolean }; res: { hash: string } }
  'git.lastMessage': { req: { root: string }; res: string }
  'git.show': { req: { root: string; ref: string; path: string }; res: GitShowResult }
  'git.log': { req: { root: string; path?: string; max?: number; skip?: number; all?: boolean }; res: { commits: GitCommit[]; rows: GraphRow[] } }
  'git.commitFiles': { req: { root: string; hash: string }; res: GitFileChange[] }
  'git.branches': { req: { root: string }; res: GitBranch[] }
  'git.checkout': { req: { root: string; branch: string; create?: boolean; from?: string; track?: boolean }; res: void }
  'git.sync': { req: { root: string; op: 'fetch' | 'pull' | 'push'; opId: string }; res: { output: string } }
  'git.cancel': { req: { opId: string }; res: boolean }
  'git.stagedDiff': { req: { root: string }; res: { stat: string; diff: string; truncated: boolean } }
  'git.trust': { req: { root: string }; res: void }
  /** клон с сервера: прогресс — событием git.progress (op: clone, root — папка клона), отмена — git.cancel */
  'git.clone': { req: { url: string; parent: string; name: string; opId: string }; res: { path: string; inWorkspace: boolean; warning?: string } }
  /** чат в отдельной ветке: рабочее дерево `<репо>.worktrees\<ветка>` от HEAD */
  'git.worktreeAdd': { req: { root: string; branch: string }; res: { path: string; branch: string } }
  'git.worktreeRemove': { req: { root: string; path: string; deleteBranch?: string }; res: { branchDeleted: boolean; branchError?: string } }
  /** «Доверять папке…» под предупреждением чата: вопрос — окном Windows в main; false — отказались */
  'trust.folder': { req: { path: string }; res: { trusted: boolean } }
  /** командные запросы к выделенному из `.efpat/prompts.json` папки — только у доверенной папки */
  'prompts.project': { req: { root: string }; res: ProjectPrompts }
  // внешние Git-серверы (GitLab, GitHub): токен остаётся в main, окну — только данные
  'forge.connections.list': { req: void; res: ForgeConnectionInfo[] }
  /** проверка до сохранения: не принят — ничего не пишется */
  'forge.connections.save': { req: { id?: string; kind: ForgeKind; baseUrl: string; token?: string }; res: ForgeConnectionInfo }
  'forge.connections.test': { req: { id: string }; res: ForgeConnectionInfo }
  'forge.connections.remove': { req: { id: string }; res: void }
  'forge.projects': { req: { conn: string; search?: string; page?: number }; res: ForgePage<ForgeProject> }
  'forge.project': { req: { conn: string; project: string; refresh?: boolean }; res: ForgeProject }
  'forge.mrs': { req: { conn: string; project: string; state: ForgeMrState | 'all'; scope: 'all' | 'mine' | 'assigned' | 'review'; search?: string; page?: number; refresh?: boolean }; res: ForgePage<ForgeMr> }
  'forge.mr': { req: { conn: string; project: string; number: number; refresh?: boolean }; res: ForgeMrDetail }
  'forge.mr.notes': { req: { conn: string; project: string; number: number }; res: ForgeNote[] }
  'forge.mr.addNote': { req: { conn: string; project: string; number: number; body: string }; res: ForgeNote }
  /** комментарий к строке диффа: main сверяет head SHA и спрашивает окном Windows; posted: false — пользователь отказался */
  'forge.mr.addLineNote': {
    req: { conn: string; project: string; number: number; sha: string; path: string; oldPath: string; side: 'new' | 'old'; line: number; oldLine?: number; body: string }
    res: { posted: boolean; note?: ForgeNote }
  }
  'forge.mr.files': { req: { conn: string; project: string; number: number }; res: { files: ForgeFileDiff[]; truncated: boolean } }
  /** вопрос — окном Windows в main; merged:false — пользователь отказался */
  'forge.mr.merge': { req: { conn: string; project: string; number: number; sha: string; method: 'merge' | 'squash' | 'rebase'; removeSource: boolean }; res: { merged: boolean; sha?: string } }
  'forge.file': { req: { conn: string; project: string; ref: string; path: string }; res: GitShowResult }
  /** папка репозитория в версии ref ('' — корень); null — такой папки нет */
  'forge.tree': { req: { conn: string; project: string; ref: string; path: string; refresh?: boolean }; res: { entries: ForgeTreeEntry[]; truncated: boolean } | null }
  'forge.branches': { req: { conn: string; project: string; search?: string; refresh?: boolean }; res: ForgePage<ForgeBranch> }
  'forge.commits': { req: { conn: string; project: string; ref?: string; page?: number }; res: ForgePage<ForgeCommit> }
  'forge.commit': { req: { conn: string; project: string; sha: string }; res: { commit: ForgeCommit; files: ForgeFileDiff[]; truncated: boolean } }
  'forge.compare': { req: { conn: string; project: string; base: string; head: string }; res: ForgeCompare }
  'forge.pushes': { req: { conn: string; project: string; refresh?: boolean }; res: ForgePush[] }
  'forge.pipelines': { req: { conn: string; project: string; ref?: string; mr?: number; sha?: string; page?: number; refresh?: boolean }; res: ForgePage<ForgePipeline> }
  'forge.jobs': { req: { conn: string; project: string; pipelineId: number }; res: ForgeJob[] }
  'forge.jobLog': { req: { conn: string; project: string; jobId: number }; res: { text: string; truncated: boolean } | null }
  'accounts.list': { req: void; res: AccountInfo[] }
  'accounts.add': { req: AccountInput; res: AccountInfo }
  'accounts.update': { req: { id: string; patch: AccountPatch }; res: AccountInfo }
  'accounts.remove': { req: { id: string }; res: void }
  'accounts.setKey': { req: { id: string; key: string }; res: AccountInfo }
  'net.check': { req: { hosts?: string[] }; res: NetCheck[] }
  /** «Работать только при подключённом VPN»: последнее состояние и проверка сейчас */
  'vpn.state': { req: void; res: VpnState }
  'vpn.check': { req: void; res: VpnState }
}

export interface EventMap {
  'settings.changed': AppSettings
  'workspace.changed': WorkspaceRecord | null
  'app.notice': { level: 'info' | 'warning' | 'error'; text: string }
  'fs.changed': { paths: string[] }
  'git.changed': { roots: string[] }
  'git.progress': GitSyncProgress
  'accounts.changed': AccountInfo[]
  /** щелчок по уведомлению Windows о чате, который ждёт ответа: открыть его вкладку */
  'chat.reveal': { chatId: string }
  /** подключения к Git-серверам изменились (без токенов) */
  'forge.changed': ForgeConnectionInfo[]
  /** внутренняя сеть пропала или появилась, или поменялась настройка проверки */
  'vpn.changed': VpnState
  /** меню приложения macOS: выполнить команду окна (только из короткого списка) */
  'menu.command': { command: 'app.about' | 'workbench.openSettings' }
}

export type IpcResult<T> = { ok: true; value: T } | { ok: false; error: { code: string; message: string } }

// проверка полноты на уровне типов
type _CheckInvoke = InvokeMap[InvokeChannel]
type _CheckEvents = EventMap[EventChannel]
export type { _CheckInvoke, _CheckEvents }

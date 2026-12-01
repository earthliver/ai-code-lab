import { shell } from 'electron'
import { lstat, mkdir, rename, stat, writeFile } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { EventEmitter } from 'node:events'
import { crawl, etagOf, isWatchableChild, listDir, readTextFile, watchRoots, writeTextFile, type Encoding } from '@efpat/files'
import type { FileStatInfo, TextFileInfo, WriteTextResult } from '@efpat/shared'
import { isBlockedPath } from '@efpat/shared/dangerousPath'
import { isInsidePath } from '@efpat/shared/platformPath'
import { t } from '@efpat/shared/i18n'
import { log } from './log'
import type { WatchService } from './watcher'

/**
 * Папки текущей рабочей области. Нужны и FileService, и PreviewRegistry (его создают отдельно), а FileService в
 * процессе один — поэтому на уровне модуля.
 */
let workspaceFolders: readonly string[] = []

/**
 * Сетевой путь и путь устройства (`\\хост\share`, `//хост/…`, `\\?\…`, `\\.\…`) — только внутри сетевой папки, которую
 * пользователь сам добавил в рабочую область. Иначе обращение Windows к хосту отдаст ему NTLM-хеш, а такой путь может
 * прийти из чужого содержимого (ссылка на файл в карточке инструмента).
 */
function assertLocalPath(path: string): void {
  if (isBlockedPath(path, workspaceFolders))
    throw Object.assign(new Error(t('Сетевой путь открывается, только если его папка добавлена в рабочую область: {path}', { path })), { code: 'NETWORK_PATH' })
}

/** Внутренние папки, изменения в которых не интересны проводнику (но .git нужен модулю Git — он слушает сам). */
const WATCH_IGNORE = ['**/node_modules/**', '**/.git/**', '**/__pycache__/**', '**/.venv/**', '**/dist/**', '**/out/**']

/** Сколько список файлов папки вне рабочей области считается свежим; старше — отдаётся и пересобирается в фоне. */
const ROOT_TTL_MS = 15_000

type FileList = { files: { path: string; rel: string }[]; truncated: boolean }

/**
 * Файлы рабочей области: чтение/запись с сохранением кодировки, наблюдение за папками (в утилите watcher),
 * индекс для Quick Open.
 */
export class FileService extends EventEmitter<{ changed: [string[]] }> {
  /** последний собранный список файлов рабочей области; после изменений на диске отдаётся, пока собирается новый */
  private index: FileList | null = null
  /** число изменений на диске: список свежий, если собран после последнего */
  private changes = 0
  private indexedAt = -1
  private building: { folders: string[]; promise: Promise<FileList> } | null = null
  /** списки папок вне рабочей области (рабочие папки чатов), по пути в нижнем регистре */
  private rootIndex = new Map<string, { at: number; data: FileList; building?: Promise<FileList> }>()
  private folders: string[] = []
  private watched = new Set<string>()
  private rewatchTimer: NodeJS.Timeout | undefined

  constructor(
    private readonly getExcludes: () => string[],
    private readonly getFallback: () => Encoding,
    private readonly backupDir: string,
    private readonly watcher: WatchService,
  ) {
    super()
    watcher.on('changed', (id, paths) => {
      if (id !== 'files') return
      this.changes++
      this.emit('changed', paths)
      this.maybeRewatch(paths)
    })
  }

  setFolders(folders: string[]): void {
    this.folders = folders
    workspaceFolders = folders
    this.index = null
    this.indexedAt = -1
    void this.applyWatch()
  }

  /** Корни наблюдения считаются заново при смене папок и при появлении новой подпапки верхнего уровня. */
  private async applyWatch(): Promise<void> {
    const folders = this.folders
    const roots = await watchRoots(folders, this.getExcludes())
    if (folders !== this.folders) return
    this.watched = new Set(roots.filter((r) => r.recursive).map((r) => r.path.toLowerCase()))
    this.watcher.set('files', roots, WATCH_IGNORE)
    log.info(`наблюдение за файлами: ${roots.length} папок`)
  }

  private maybeRewatch(paths: string[]): void {
    const tops = new Set(this.folders.map((f) => resolve(f).toLowerCase()))
    const fresh = paths.filter((p) => tops.has(dirname(resolve(p)).toLowerCase()) && !this.watched.has(resolve(p).toLowerCase()) && isWatchableChild(basename(p), this.getExcludes()))
    if (!fresh.length) return
    // lstat: не идти по ссылке — корень облака (ссылка) не папка и наблюдения не получает
    void Promise.all(fresh.map((p) => lstat(p).then((s) => s.isDirectory(), () => false))).then((dirs) => {
      if (!dirs.some(Boolean)) return
      clearTimeout(this.rewatchTimer)
      this.rewatchTimer = setTimeout(() => void this.applyWatch(), 1000)
    })
  }

  rootOf(path: string): string {
    return this.folders.find((f) => isInsidePath(f, path)) ?? dirname(path)
  }

  async listDir(path: string, root: string) {
    assertLocalPath(path)
    return listDir(path, root, this.getExcludes())
  }

  async readText(path: string, encoding?: Encoding): Promise<TextFileInfo> {
    assertLocalPath(path)
    return readTextFile(path, { encoding, fallback: this.getFallback() })
  }

  async writeText(req: { path: string; text: string; encoding: Encoding; eol: 'CRLF' | 'LF'; expectedEtag?: string; force?: boolean }): Promise<WriteTextResult> {
    assertLocalPath(req.path)
    return writeTextFile(req.path, req.text, { ...req, backupDir: join(this.backupDir, new Date().toISOString().slice(0, 10)) })
  }

  async stat(path: string): Promise<FileStatInfo> {
    assertLocalPath(path)
    try {
      const st = await stat(path)
      return { exists: true, kind: st.isDirectory() ? 'dir' : 'file', size: st.size, mtimeMs: st.mtimeMs, etag: etagOf(st) }
    } catch {
      return { exists: false }
    }
  }

  async create(path: string, kind: 'file' | 'dir'): Promise<void> {
    const st = await this.stat(path)
    if (st.exists) throw Object.assign(new Error(t('Файл или папка с таким именем уже есть')), { code: 'EEXIST' })
    if (kind === 'dir') await mkdir(path, { recursive: true })
    else {
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, '', { flag: 'wx' })
    }
  }

  async rename(from: string, to: string): Promise<void> {
    assertLocalPath(from)
    const st = await this.stat(to)
    if (st.exists && resolve(from).toLowerCase() !== resolve(to).toLowerCase())
      throw Object.assign(new Error(t('Файл или папка с таким именем уже есть')), { code: 'EEXIST' })
    await rename(from, to)
  }

  async trash(path: string): Promise<void> {
    assertLocalPath(path)
    await shell.trashItem(path)
  }

  /**
   * Файлы рабочей области или одной папки (`root` — рабочая папка чата для упоминаний через @). Папка внутри рабочей
   * области берётся из общего списка — за ним следит наблюдение за файлами; папка вне её обходится отдельно, и
   * список живёт ROOT_TTL_MS (наблюдения за ней нет).
   */
  async getIndex(refresh = false, root?: string): Promise<FileList> {
    if (root !== undefined && !isAbsolute(root)) throw Object.assign(new Error(t('Нужен полный путь к папке')), { code: 'BAD_PATH' })
    if (!root) return this.workspaceIndex(refresh)
    assertLocalPath(root)
    const dir = resolve(root)
    const key = dir.toLowerCase()
    const inside = this.folders.some((f) => {
      const top = resolve(f).toLowerCase()
      return key === top || key.startsWith(top.endsWith(sep) ? top : top + sep)
    })
    if (inside) {
      const idx = await this.workspaceIndex(refresh)
      // обрезанный индекс (потолок файлов) мог не дойти до этой папки — тогда обходим её саму
      if (!idx.truncated) {
        const prefix = key.endsWith(sep) ? key : key + sep
        const files = idx.files.filter((f) => f.path.toLowerCase().startsWith(prefix)).map((f) => ({ path: f.path, rel: relative(dir, f.path) }))
        return { files, truncated: false }
      }
    }
    const hit = this.rootIndex.get(key)
    if (hit && !refresh && Date.now() - hit.at < ROOT_TTL_MS) return hit.data
    // устаревший список отдаём сразу и пересобираем в фоне — ждёт только самый первый раз
    const build =
      hit?.building ??
      crawl([dir], this.getExcludes()).then((idx) => {
        const data = { files: idx.files.map((f) => ({ path: f.path, rel: f.rel })), truncated: idx.truncated }
        this.rootIndex.delete(key)
        this.rootIndex.set(key, { at: Date.now(), data })
        while (this.rootIndex.size > 8) this.rootIndex.delete(this.rootIndex.keys().next().value!)
        return data
      })
    if (!hit) return build
    if (!hit.building) {
      hit.building = build
      build.catch(() => undefined).finally(() => (hit.building = undefined))
    }
    return refresh ? build : hit.data
  }

  /**
   * Список файлов рабочей области. Файлы менялись — прежний список отдаётся сразу, а новый собирается в фоне к
   * следующему разу: обход всего профиля идёт секунды, а журналы Claude Code в нём меняются каждую секунду.
   */
  private workspaceIndex(refresh: boolean): Promise<FileList> {
    if (this.index && !refresh && this.indexedAt === this.changes) return Promise.resolve(this.index)
    const folders = this.folders
    if (this.building?.folders !== folders) {
      const at = this.changes
      const promise = crawl(folders, this.getExcludes())
        .then((idx) => {
          const list = { files: idx.files.map((f) => ({ path: f.path, rel: f.rel })), truncated: idx.truncated }
          if (folders === this.folders) {
            this.index = list
            this.indexedAt = at
          }
          return list
        })
        .finally(() => {
          if (this.building?.promise === promise) this.building = null
        })
      this.building = { folders, promise }
    }
    return this.index && !refresh ? Promise.resolve(this.index) : this.building!.promise
  }

  relative(path: string): string {
    return relative(this.rootOf(path), path)
  }
}

/** Токены протокола efpat-preview: каждой папке-корню — свой источник (origin) и свой CSP. */
export class PreviewRegistry {
  private byToken = new Map<string, { root: string; allowExternal: boolean }>()
  private byKey = new Map<string, string>()

  register(root: string, allowExternal: boolean): { token: string; origin: string } {
    // картинка и PDF открываются превью без fs.readText: сетевую папку файла отсекаем здесь
    assertLocalPath(root)
    const key = `${resolve(root).toLowerCase()}|${allowExternal ? 1 : 0}`
    let token = this.byKey.get(key)
    if (!token) {
      token = randomBytes(8).toString('hex')
      this.byKey.set(key, token)
      this.byToken.set(token, { root: resolve(root), allowExternal })
    }
    return { token, origin: `efpat-preview://${token}` }
  }

  get(token: string) {
    const entry = this.byToken.get(token)
    // сетевую папку убрали из рабочей области — выданный раньше токен больше не работает
    return entry && !isBlockedPath(entry.root, workspaceFolders) ? entry : undefined
  }
}

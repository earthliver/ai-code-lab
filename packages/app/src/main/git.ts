import { shell } from 'electron'
import { readFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { EventEmitter } from 'node:events'
import { applyProxyEnv, type EffectiveProxy } from '@efpat/shared'
import type { GitRemoteInfo, GitRepoInfo, GitShowResult, GitStatus, GitSyncProgress } from '@efpat/shared/git'
import { t } from '@efpat/shared/i18n'
import { decode, detectEncoding, looksBinary, type Encoding } from '@efpat/files'
import { classifyRemoteError, cloneRepo, cloneUrlProblem, findRepos, firstErrorLine, GitError, GitRepo, gitVersionOk, guessForgeKind, inspectGitConfig, layoutGraph, lsRemote, parseRemoteUrl, pickPrimaryRemote, readRemotes, readSshAliases, resolveGitPath, runGit, sanitizeRepoName, type RunEnv } from '@efpat/git'
import { forbiddenFolder } from '@efpat/shared/forbiddenFolder'
import { existsSync } from 'node:fs'
import { realpath, rm, stat } from 'node:fs/promises'
import { log } from './log'
import type { WatchService } from './watcher'
import type { TrustStore } from './trust'

/** В .git объекты и журналы ссылок меняются пачками и ничего нового не говорят. */
const GIT_WATCH_IGNORE = ['objects/**', 'logs/**', '**/*.lock']

/** Переменные родителя, которые не должны доходить до git (терминал VS Code, Electron). */
const STRIP = /^(VSCODE_|ELECTRON_|CLAUDE_CODE_|EFPAT_)/

function forbidden(message: string): Error {
  return Object.assign(new Error(message), { code: 'FORBIDDEN' })
}

/**
 * Git рабочей области: список репозиториев (включая вложенные в `apps\`), наблюдение за `.git`
 * (индекс, HEAD, refs) и правками в рабочей копии, операции панели и синхронизация.
 * Окно может работать только с найденными репозиториями и путями внутри них.
 */
export class GitService extends EventEmitter<{ changed: [string[]]; progress: [GitSyncProgress] }> {
  private repos = new Map<string, GitRepo>()
  /** недоверенные репозитории (опасный .git/config, не отмечены доверенными): корень → причины. git на них не запускаем. */
  private unsafe = new Map<string, string[]>()
  /** папка .git (в нижнем регистре) → корень репозитория */
  private gitDirs = new Map<string, string>()
  private pending = new Set<string>()
  private timer: NodeJS.Timeout | undefined
  private ops = new Map<string, AbortController>()
  private folders: string[] = []
  private scanning: Promise<void> | null = null
  private proxy: EffectiveProxy = { url: null, noProxy: '' } as EffectiveProxy
  /** алиасы хостов из ~/.ssh/config (Host → HostName) — перечитываются при каждом поиске репозиториев */
  private sshAliases = new Map<string, string>()
  /** хост → вид сервера и подключение «Git-серверы» (задаёт main, когда подключения есть) */
  private classify: ((host: string) => { kind?: 'gitlab' | 'github'; connectionId?: string } | undefined) | null = null

  constructor(
    private readonly getFallback: () => Encoding,
    private readonly watcher: WatchService,
    private readonly trust: TrustStore,
  ) {
    super()
    watcher.on('changed', (id, paths) => {
      if (id !== 'git') return
      for (const p of paths) {
        const lp = resolve(p).toLowerCase()
        for (const [dir, root] of this.gitDirs) if (lp === dir || lp.startsWith(dir + sep)) this.touch(root)
      }
    })
  }

  setProxy(p: EffectiveProxy): void {
    this.proxy = p
  }

  /** Подключения к серверам сменились: метка «внешний» узнаёт вид сервера и подключение по хосту. */
  setClassifier(fn: (host: string) => { kind?: 'gitlab' | 'github'; connectionId?: string } | undefined): void {
    this.classify = fn
  }

  /** Удалённый на сервере (метка «внешний»): из .git/config без запуска git; локальные удалённые — нет метки. */
  private async remoteOf(root: string): Promise<GitRemoteInfo | undefined> {
    const pick = pickPrimaryRemote(await readRemotes(root).catch(() => []), this.sshAliases)
    if (!pick) return undefined
    const { host, port, path, protocol, url } = pick.parsed
    const known = this.classify?.(host)
    const kind = known?.kind ?? guessForgeKind(host)
    return { name: pick.name, url, host, ...(port ? { port } : {}), path, protocol, ...(kind ? { kind } : {}), ...(known?.connectionId ? { connectionId: known.connectionId } : {}), others: pick.others }
  }

  private runEnv(): RunEnv {
    const env: Record<string, string | undefined> = {}
    for (const [k, v] of Object.entries(process.env)) if (!STRIP.test(k)) env[k] = v
    applyProxyEnv(env, this.proxy)
    // абсолютный путь к git: не из рабочей папки репозитория (F1); null — fallback на имя под защитой флага
    return { env, gitPath: resolveGitPath() ?? undefined }
  }

  setFolders(folders: string[]): Promise<void> {
    this.folders = folders
    this.scanning = this.rescan()
    return this.scanning
  }

  private async rescan(): Promise<void> {
    const env = this.runEnv()
    this.sshAliases = await readSshAliases()
    let roots: string[] = []
    try {
      roots = await findRepos(this.folders, { env })
    } catch (e) {
      log.warn(`поиск репозиториев: ${(e as Error).message}`)
    }
    // репозиторий с исполняемыми ключами в .git/config не трогаем автоматически, пока пользователь не доверил (F2)
    const reasons = await Promise.all(roots.map((r) => inspectGitConfig(r).catch(() => [] as string[])))
    const repos = new Map<string, GitRepo>()
    this.unsafe = new Map()
    roots.forEach((r, i) => {
      const bad = reasons[i] ?? []
      if (bad.length && !this.trust.isTrusted(r)) this.unsafe.set(r, bad)
      else repos.set(r.toLowerCase(), new GitRepo(r, env))
    })
    this.repos = repos
    if (this.unsafe.size) log.warn(`git: недоверенных репозиториев — ${this.unsafe.size} (опасный .git/config)`)
    log.info(`git: репозиториев в рабочей области — ${repos.size}`)
    this.emit('changed', roots)
    await this.watchGitDirs()
  }

  /** Отметить репозиторий доверенным (исполняемые настройки .git/config) и пересканировать. */
  async setTrusted(root: string): Promise<void> {
    this.trust.trust(root)
    await this.setFolders(this.folders)
  }

  /** `.git` в проводнике не наблюдается — индекс, HEAD и refs слушаем здесь (через утилиту watcher). */
  private async watchGitDirs(): Promise<void> {
    const repos = [...this.repos.values()]
    const dirs = await Promise.all(
      repos.map((repo) =>
        repo.getGitDir().then(
          (dir) => [resolve(dir), repo.root] as const,
          (e) => {
            log.warn(`git: не удалось наблюдать за ${repo.root}: ${(e as Error).message}`)
            return null
          },
        ),
      ),
    )
    this.gitDirs = new Map(dirs.filter((d) => d !== null).map(([dir, root]) => [dir.toLowerCase(), root]))
    this.watcher.set(
      'git',
      [...this.gitDirs.keys()].map((dir) => ({ path: dir, recursive: true })),
      GIT_WATCH_IGNORE,
      300,
    )
  }

  private touch(root: string): void {
    this.pending.add(root)
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      const roots = [...this.pending]
      this.pending.clear()
      if (roots.length) this.emit('changed', roots)
    }, 300)
  }

  /** Правки файлов из проводника: какие репозитории затронуты. */
  onFilesChanged(paths: string[]): void {
    for (const p of paths) {
      const r = this.repoOfPath(p)
      if (r) this.touch(r.root)
    }
  }

  private repoOfPath(p: string): GitRepo | undefined {
    const lp = resolve(p).toLowerCase()
    let best: GitRepo | undefined
    for (const [k, r] of this.repos) if ((lp === k || lp.startsWith(k + sep)) && (!best || k.length > best.root.length)) best = r
    return best
  }

  private async repo(root: string): Promise<GitRepo> {
    if (this.scanning) await this.scanning
    const r = this.repos.get(resolve(root).toLowerCase())
    if (!r) {
      if (this.unsafe.has(resolve(root))) throw forbidden(t('Репозиторий не доверенный: в его .git/config есть исполняемые настройки. Откройте панель Git и нажмите «Доверять», если это ваш репозиторий.'))
      throw forbidden(t('Репозиторий не из рабочей области: {root}', { root }))
    }
    return r
  }

  /** Пути от окна: относительные — от корня, абсолютные — только внутри репозитория. */
  private paths(repo: GitRepo, paths: string[]): string[] {
    return paths.map((p) => {
      const abs = isAbsolute(p) ? resolve(p) : resolve(repo.root, p)
      const rel = relative(repo.root, abs)
      if (rel.startsWith('..') || isAbsolute(rel)) throw forbidden(t('Путь вне репозитория: {path}', { path: p }))
      return rel.replace(/\\/g, '/') || '.'
    })
  }

  async list(refresh = false): Promise<GitRepoInfo[]> {
    if (refresh) await this.setFolders(this.folders)
    else if (this.scanning) await this.scanning
    const safe = await Promise.all(
      [...this.repos.values()].map(async (r) => {
        const remote = await this.remoteOf(r.root)
        try {
          return { root: r.root, name: basename(r.root), status: await r.status(), ...(remote ? { remote } : {}) }
        } catch (e) {
          return { root: r.root, name: basename(r.root), status: null, error: (e as Error).message, ...(remote ? { remote } : {}) }
        }
      }),
    )
    // недоверенные — без git, с причинами и кнопкой «Доверять» в панели
    const unsafe: GitRepoInfo[] = await Promise.all(
      [...this.unsafe.entries()].map(async ([root, unsafeReasons]) => {
        const remote = await this.remoteOf(root)
        return { root, name: basename(root), status: null, unsafe: true, unsafeReasons, ...(remote ? { remote } : {}) }
      }),
    )
    return [...safe, ...unsafe]
  }

  async status(root: string): Promise<GitStatus> {
    return (await this.repo(root)).status()
  }

  async stage(root: string, paths: string[]): Promise<void> {
    const r = await this.repo(root)
    await r.stage(this.paths(r, paths))
  }

  async unstage(root: string, paths: string[]): Promise<void> {
    const r = await this.repo(root)
    await r.unstage(this.paths(r, paths))
  }

  /** Отменить правки (необратимо); неотслеживаемые файлы — в Корзину, не насовсем. */
  async discard(root: string, paths: string[], untracked: string[] = []): Promise<void> {
    const r = await this.repo(root)
    await r.discard(this.paths(r, paths))
    for (const rel of this.paths(r, untracked)) await shell.trashItem(join(r.root, rel))
    this.touch(r.root)
  }

  async commit(root: string, o: { message: string; amend?: boolean; signoff?: boolean }): Promise<{ hash: string }> {
    const r = await this.repo(root)
    return { hash: await r.commit(o) }
  }

  async lastMessage(root: string): Promise<string> {
    return (await this.repo(root)).lastMessage()
  }

  /**
   * Версия файла для диффа: 'WORKTREE' — с диска, 'INDEX' / 'HEAD' / хеш — из git. Кодировка —
   * та же цепочка, что у редактора (BOM → UTF-8 → запасная), чтобы обе стороны диффа совпадали.
   */
  async show(root: string, ref: string, path: string): Promise<GitShowResult> {
    const r = await this.repo(root)
    const [rel] = this.paths(r, [path])
    let buf: Buffer | null
    if (ref === 'WORKTREE') {
      try {
        buf = await readFile(join(r.root, rel!))
      } catch {
        buf = null
      }
    } else {
      if (!/^(INDEX|HEAD|[0-9a-f]{4,40}(\^|~\d*)?)$/i.test(ref)) throw forbidden(t('Недопустимая версия: {ref}', { ref }))
      buf = await r.show(ref, rel!)
    }
    if (!buf) return { text: '', missing: true, binary: false, encoding: 'utf8' }
    if (looksBinary(buf)) return { text: '', missing: false, binary: true, encoding: 'binary' }
    const enc = detectEncoding(buf, this.getFallback())
    return { text: decode(buf, enc), missing: false, binary: false, encoding: enc }
  }

  async log(root: string, o: { path?: string; max?: number; skip?: number; all?: boolean }) {
    const r = await this.repo(root)
    const path = o.path ? this.paths(r, [o.path])[0] : undefined
    const commits = await r.log({ ...o, path })
    // граф — только для общей истории: у истории файла ветвления не видны
    return { commits, rows: path ? [] : layoutGraph(commits) }
  }

  async commitFiles(root: string, hash: string) {
    if (!/^[0-9a-f]{4,40}$/i.test(hash)) throw forbidden(t('Недопустимый хеш'))
    return (await this.repo(root)).commitFiles(hash)
  }

  async branches(root: string) {
    return (await this.repo(root)).branches()
  }

  async checkout(root: string, o: { branch: string; create?: boolean; from?: string; track?: boolean }): Promise<void> {
    const r = await this.repo(root)
    if (/^-/.test(o.branch) || (o.from && /^-/.test(o.from))) throw forbidden(t('Недопустимое имя ветки'))
    if (o.create) await r.createBranch(o.branch, o.from)
    else if (o.track) await r.checkoutRemote(o.branch)
    else await r.checkout(o.branch)
  }

  async sync(root: string, op: 'fetch' | 'pull' | 'push', opId: string): Promise<{ output: string }> {
    const r = await this.repo(root)
    const ac = new AbortController()
    this.ops.set(opId, ac)
    const progress = (p: Partial<GitSyncProgress>) => this.emit('progress', { opId, root: r.root, op, text: '', ...p })
    progress({ text: op === 'fetch' ? t('Получение…') : op === 'pull' ? t('Получение и слияние…') : t('Отправка…') })
    try {
      const output = await r.sync(op, { signal: ac.signal, onProgress: (text) => progress({ text }) })
      progress({ text: t('Готово'), done: true })
      return { output }
    } catch (e) {
      progress({ text: (e as Error).message, done: true, error: (e as Error).message })
      throw e
    } finally {
      this.ops.delete(opId)
      this.touch(r.root)
    }
  }

  /**
   * Клон с сервера в parent/name: адрес только ssh/scp/https, папка не системная и ещё не существует, предпроверка
   * доступа (ls-remote) с понятной ошибкой, прогресс и сторож тишины, при сбое и отмене папка удаляется. Клон
   * отмечается недоверенным (исключение в trust.json): чужой код не запустит хуки и MCP проекта, даже если лежит
   * в доверенном профиле. Внутри рабочей области (до двух уровней) — сразу пересканирование.
   */
  async clone(req: { url: string; parent: string; name: string; opId: string }, o: { e2e?: boolean } = {}): Promise<{ path: string; inWorkspace: boolean; warning?: string }> {
    const url = req.url.trim()
    // e2e: клон из локального bare (file://) во временную папку (она в AppData) — только за воротами e2e
    const problem = cloneUrlProblem(url, { allowFile: o.e2e })
    if (problem) throw Object.assign(new Error(problem), { code: 'VALIDATION_FAILED' })
    const parent = resolve(req.parent)
    const isDir = isAbsolute(req.parent) && (await stat(parent).then((s) => s.isDirectory(), () => false))
    if (!isDir) throw Object.assign(new Error(t('Папка не найдена: {path}', { path: parent })), { code: 'NOT_FOUND' })
    const fenv = o.e2e ? { ...process.env, LOCALAPPDATA: 'Z:\\e2e\\local', APPDATA: 'Z:\\e2e\\roaming', USERPROFILE: 'Z:\\e2e\\user', TMPDIR: '/efpat-e2e-no-such-tmp/' } : process.env
    const why = forbiddenFolder(parent, fenv) ?? forbiddenFolder(await realpath(parent).catch(() => parent), fenv)
    if (why) throw Object.assign(new Error(t('Сюда клонировать нельзя: {why}', { why })), { code: 'FORBIDDEN' })
    const name = sanitizeRepoName(req.name)
    const target = join(parent, name)
    if (existsSync(target)) throw Object.assign(new Error(t('Папка уже есть: {path} — выберите другое имя', { path: target })), { code: 'ALREADY_EXISTS' })
    const env = this.runEnv()
    const host = parseRemoteUrl(url, this.sshAliases)?.host ?? ''
    const ac = new AbortController()
    this.ops.set(req.opId, ac)
    const progress = (p: Partial<GitSyncProgress>) => this.emit('progress', { opId: req.opId, root: target, op: 'clone', text: '', ...p })
    let warning: string | undefined
    try {
      const v = await runGit(['--version'], { cwd: parent, env: env.env, gitPath: env.gitPath }).catch(() => null)
      if (v && !gitVersionOk(v.stdout.toString('utf8'))) warning = t('Git старее 2.45.1 — обновите Git for Windows: в старых версиях клонирование чужих репозиториев небезопасно')
      progress({ text: t('Проверка доступа к {host}…', { host: host || url }) })
      await lsRemote(url, parent, { env: env.env, gitPath: env.gitPath, signal: ac.signal }).catch((e) => {
        throw this.cloneError(e as GitError, url, host)
      })
      progress({ text: t('Клонирование…') })
      await cloneRepo(url, parent, name, {
        env: env.env,
        gitPath: env.gitPath,
        signal: ac.signal,
        onProgress: (text) => progress({ text }),
        onIdle: () => progress({ text: t('Сервер молчит — возможно, ssh ждёт пароль ключа или подтверждение хоста. Проверьте в терминале: ssh -T git@{host}', { host: host || 'host' }) }),
      }).catch((e) => {
        throw this.cloneError(e as GitError, url, host)
      })
      this.trust.deny(target)
      const inWorkspace = this.folders.some((f) => {
        const rel = relative(resolve(f), target)
        return !!rel && !rel.startsWith('..') && !isAbsolute(rel) && rel.split(/[\\/]/).length <= 2
      })
      log.info(`git: клонирован ${host} → ${target}${inWorkspace ? '' : ' (вне рабочей области)'}`)
      progress({ text: t('Готово'), done: true })
      if (inWorkspace) await this.setFolders(this.folders)
      return { path: target, inWorkspace, ...(warning ? { warning } : {}) }
    } catch (e) {
      progress({ text: (e as Error).message, done: true, error: (e as Error).message })
      // папки до нас не было — после сбоя или отмены её не оставляем (Windows держит файлы короткое время)
      await rm(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }).catch((err) => log.warn(`git: не удалена папка неудачного клона ${target}: ${(err as Error).message}`))
      throw e
    } finally {
      this.ops.delete(req.opId)
    }
  }

  /** Папка рабочих деревьев репозитория: рядом с ним, `<репо>.worktrees` (внутри — git status репозитория не чист). */
  private worktreeBase(root: string): string {
    return join(dirname(root), `${basename(root)}.worktrees`)
  }

  /**
   * Чат в отдельной ветке: новая ветка от HEAD и рабочее дерево `<репо>.worktrees\<ветка>`. Доверие — как у самого
   * репозитория (код тот же): доверенный — папка отмечается доверенной, недоверенный — нет.
   */
  async worktreeAdd(root: string, branch: string, o: { e2e?: boolean } = {}): Promise<{ path: string; branch: string }> {
    const repo = await this.repo(root)
    const env = this.runEnv()
    const run = (args: string[]) => runGit(args, { cwd: repo.root, env: env.env, gitPath: env.gitPath, timeoutMs: 120_000 })
    const name = branch.trim()
    const bad = () => Object.assign(new Error(t('Недопустимое имя ветки: «{name}»', { name: name.slice(0, 80) })), { code: 'VALIDATION_FAILED' })
    if (!name || name.startsWith('-') || name.length > 200) throw bad()
    await run(['check-ref-format', '--branch', name]).catch(() => {
      throw bad()
    })
    const folder = name.replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^[.-]+/, '') || 'worktree'
    const path = join(this.worktreeBase(repo.root), folder)
    if (existsSync(path)) throw Object.assign(new Error(t('Папка уже есть: {path} — выберите другое имя', { path })), { code: 'ALREADY_EXISTS' })
    // e2e: временная папка теста лежит в AppData — как у клона, только за воротами отдельной папки данных
    const fenv = o.e2e ? { ...process.env, LOCALAPPDATA: 'Z:\\e2e\\local', APPDATA: 'Z:\\e2e\\roaming', USERPROFILE: 'Z:\\e2e\\user', TMPDIR: '/efpat-e2e-no-such-tmp/' } : process.env
    const why = forbiddenFolder(path, fenv)
    if (why) throw forbidden(t('Здесь рабочее дерево создать нельзя: {why}', { why }))
    await run(['worktree', 'add', '-b', name, path, 'HEAD']).catch((e) => {
      throw Object.assign(new Error(firstErrorLine((e as GitError).stderr ?? '') || (e as Error).message), { code: 'GIT_FAILED' })
    })
    if (this.trust.isTrusted(repo.root)) this.trust.trust(path)
    log.info(`git: рабочее дерево ${name} → ${path}`)
    return { path, branch: name }
  }

  /**
   * Убрать рабочее дерево чата: только из папки `<репо>.worktrees` этого репозитория, без --force (несохранённые правки
   * git не даст потерять — ошибка уходит пользователю). deleteBranch — ещё и ветку, только слитую (`branch -d`).
   */
  async worktreeRemove(root: string, path: string, deleteBranch?: string): Promise<{ branchDeleted: boolean; branchError?: string }> {
    const repo = await this.repo(root)
    const target = resolve(path)
    if (!target.toLowerCase().startsWith(this.worktreeBase(repo.root).toLowerCase() + sep)) throw forbidden(t('Это не рабочее дерево чата: {path}', { path }))
    const env = this.runEnv()
    const run = (args: string[]) => runGit(args, { cwd: repo.root, env: env.env, gitPath: env.gitPath, timeoutMs: 120_000 })
    await run(['worktree', 'remove', target]).catch((e) => {
      throw Object.assign(new Error(firstErrorLine((e as GitError).stderr ?? '') || (e as Error).message), { code: 'GIT_FAILED' })
    })
    this.trust.untrust(target)
    log.info(`git: рабочее дерево убрано ${target}`)
    if (!deleteBranch) return { branchDeleted: false }
    try {
      await run(['branch', '-d', '--', deleteBranch])
      return { branchDeleted: true }
    } catch (e) {
      return { branchDeleted: false, branchError: firstErrorLine((e as GitError).stderr ?? '') || (e as Error).message }
    }
  }

  /** Ошибка ls-remote/clone с подсказкой по виду: ключ хоста, ключ ssh, DNS, сертификат, вход, нет доступа. */
  private cloneError(e: GitError, url: string, host: string): Error {
    const kind = classifyRemoteError(e.stderr ?? '', e.code)
    const h = host || url
    const text: Record<string, string> = {
      HOST_KEY: t('Ключ хоста {host} ещё не подтверждён. Один раз выполните в терминале «ssh -T git@{host}», сверьте отпечаток с опубликованным на сервере и ответьте yes — потом повторите клонирование.', { host: h }),
      PUBLICKEY: t('Сервер {host} не принял ваш SSH-ключ: добавьте открытый ключ (~\\.ssh\\id_*.pub) в профиль на сервере или клонируйте по HTTPS.', { host: h }),
      DNS: t('Сервер {host} не найден — проверьте адрес и сеть (VPN).', { host: h }),
      TLS: t('Git не принял сертификат сервера {host}. Git может проверять его по хранилищу Windows: git config --global http.sslBackend schannel', { host: h }),
      AUTH: t('Вход по HTTPS на {host} не удался — проверьте учётную запись в Git Credential Manager или клонируйте по SSH.', { host: h }),
      NOT_FOUND: t('Репозиторий не найден или нет доступа: {url}', { url }),
      TIMEOUT: e.message || t('Сервер {host} не ответил вовремя', { host: h }),
      CANCELLED: t('Отменено'),
      OTHER: firstErrorLine(e.stderr ?? '') || e.message,
    }
    return Object.assign(new Error(text[kind] ?? e.message), { code: kind === 'CANCELLED' ? 'CANCELLED' : `CLONE_${kind}` })
  }

  cancel(opId: string): boolean {
    const ac = this.ops.get(opId)
    ac?.abort()
    return !!ac
  }

  async stagedDiff(root: string) {
    return (await this.repo(root)).stagedDiff()
  }

  dispose(): void {
    for (const ac of this.ops.values()) ac.abort()
  }
}

/**
 * Внешние Git-серверы (GitLab, GitHub): подключения, кэш ответов, сопоставление хоста удалённого с подключением,
 * слияние с подтверждением окном Windows. Токен не покидает main: окно получает только данные. HTTP — через
 * `net.fetch` (прокси сессии и хранилище сертификатов Windows), в журнал — метод, путь, статус и время.
 */
import { createForgeAdapter, forgeEndpoint, ForgeError, type ForgeAdapter, type ForgeEndpoint, type Fetcher, type MrListQuery } from '@efpat/git/forge'
import type { GitShowResult } from '@efpat/shared/git'
import { FORGE_PROJECT_RE, type ForgeConnectionInfo, type ForgeConnectionInput, type ForgeMrDetail, type ForgeNote } from '@efpat/shared/forge'
import { t } from '@efpat/shared/i18n'
import type { ForgeStore, StoredForge } from './forgeStore'
import { log } from './log'

/** Что показать в окне подтверждения слияния; true — пользователь согласился. */
export type MergeConfirm = (d: { project: string; mr: ForgeMrDetail; method: string; removeSource: boolean; server: string; kind: 'gitlab' | 'github' }) => Promise<boolean>

/** Окно подтверждения комментария к строке диффа: где и что уйдёт на сервер; true — отправить. */
export type CommentConfirm = (d: { project: string; mr: ForgeMrDetail; path: string; line: number; side: 'new' | 'old'; body: string; server: string; kind: 'gitlab' | 'github' }) => Promise<boolean>

export interface LineNoteInput {
  sha: string
  path: string
  oldPath: string
  side: 'new' | 'old'
  line: number
  oldLine?: number
  body: string
}

const CACHE_MS = 30_000

const fail = (code: string, message: string) => Object.assign(new Error(message), { code })

export class ForgeService {
  private adapters = new Map<string, { token: string; adapter: ForgeAdapter }>()
  private cache = new Map<string, { at: number; value: Promise<unknown> }>()

  constructor(
    private readonly store: ForgeStore,
    private readonly fetchImpl: Fetcher,
    private readonly confirmMerge: MergeConfirm,
    /** e2e: http://127.0.0.1 разрешён только с EFPAT_DATA_DIR и EFPAT_E2E_FORGE=1 */
    private readonly allowLoopbackHttp = false,
    /** комментарий к строке диффа; без окна (тесты) — не отправлять */
    private readonly confirmComment: CommentConfirm = async () => false,
  ) {
    store.on('changed', () => {
      this.adapters.clear()
      this.cache.clear()
    })
  }

  /** fetch с журналом: метод, путь, статус, время — без заголовков и запроса. */
  private logged: Fetcher = async (url, init) => {
    const t0 = Date.now()
    const what = `${init?.method ?? 'GET'} ${new URL(url).host}${new URL(url).pathname}`
    try {
      const r = await this.fetchImpl(url, init)
      log.info(`forge: ${what} → ${r.status} (${Date.now() - t0} мс)`)
      return r
    } catch (e) {
      log.warn(`forge: ${what} — ${(e as Error).message}`)
      throw e
    }
  }

  list(): ForgeConnectionInfo[] {
    return this.store.list()
  }

  /** Вид сервера и подключение для хоста удалённого (метка «внешний» в панели Git). */
  classify(host: string): { kind?: 'gitlab' | 'github'; connectionId?: string } | undefined {
    const c = this.store.matchHost(host)
    return c ? { kind: c.kind, connectionId: c.id } : undefined
  }

  private endpointOf(c: StoredForge): ForgeEndpoint {
    return { kind: c.kind, baseUrl: c.baseUrl, apiUrl: c.apiUrl, webHost: c.webHost, ...(c.graphqlUrl ? { graphqlUrl: c.graphqlUrl } : {}) }
  }

  private adapter(id: string): ForgeAdapter {
    const c = this.store.get(id)
    if (!c) throw fail('NOT_FOUND', t('Подключение к серверу не найдено — подключите его в «Аккаунтах»'))
    const token = this.store.token(id)
    const hit = this.adapters.get(id)
    if (hit && hit.token === token) return hit.adapter
    const adapter = createForgeAdapter(this.endpointOf(c), token, this.logged)
    this.adapters.set(id, { token, adapter })
    return adapter
  }

  /** Проверить и сохранить: не принят — ничего не пишется (рабочий токен не затирается плохим). */
  async save(input: ForgeConnectionInput): Promise<ForgeConnectionInfo> {
    const e = forgeEndpoint(input.kind, input.baseUrl, { allowLoopbackHttp: this.allowLoopbackHttp })
    const prev = input.id ? this.store.get(input.id) : this.store.find(e.kind, e.baseUrl)
    if (input.id && !prev) throw fail('NOT_FOUND', t('Подключение к серверу не найдено — подключите его в «Аккаунтах»'))
    if (prev && prev.kind !== e.kind) throw fail('VALIDATION_FAILED', t('Вид сервера менять нельзя — удалите подключение и создайте новое'))
    const token = input.token?.trim() || (prev ? this.store.token(prev.id) : '')
    if (!token) throw fail('CREDENTIAL_REQUIRED', t('Введите токен доступа'))
    const check = await createForgeAdapter(e, token, this.logged).check()
    const id = prev?.id ?? this.store.newId(e.kind)
    return this.store.put(
      {
        id,
        kind: e.kind,
        baseUrl: e.baseUrl,
        apiUrl: e.apiUrl,
        ...(e.graphqlUrl ? { graphqlUrl: e.graphqlUrl } : {}),
        webHost: e.webHost,
        sshHosts: check.sshHosts,
        user: check.user,
        scopes: check.scopes,
        expiresAt: check.expiresAt,
        canWrite: check.canWrite,
        ...(check.version ? { serverVersion: check.version } : {}),
        lastCheckAt: Date.now(),
        lastCheckOk: true,
      },
      input.token?.trim() ? token : undefined,
    )
  }

  async test(id: string): Promise<ForgeConnectionInfo> {
    try {
      const check = await this.adapter(id).check()
      return this.store.record(id, {
        sshHosts: check.sshHosts,
        user: check.user,
        scopes: check.scopes,
        expiresAt: check.expiresAt,
        canWrite: check.canWrite,
        ...(check.version ? { serverVersion: check.version } : {}),
        lastCheckAt: Date.now(),
        lastCheckOk: true,
        error: undefined,
      })!
    } catch (e) {
      const info = this.store.record(id, { lastCheckAt: Date.now(), lastCheckOk: false, error: (e as Error).message.slice(0, 300) })
      if (!info) throw e
      return info
    }
  }

  remove(id: string): void {
    this.store.remove(id)
  }

  /** Общая проверка проекта и кэш чтения на 30 с (refresh — мимо кэша). */
  private read<T>(conn: string, key: string, refresh: boolean | undefined, fn: (a: ForgeAdapter) => Promise<T>): Promise<T> {
    const k = `${conn}|${key}`
    const hit = this.cache.get(k)
    if (!refresh && hit && Date.now() - hit.at < CACHE_MS) return hit.value as Promise<T>
    const value = fn(this.adapter(conn))
    this.cache.set(k, { at: Date.now(), value })
    value.catch(() => this.cache.delete(k))
    return value
  }

  private project(p: string): string {
    if (!FORGE_PROJECT_RE.test(p)) throw fail('BAD_REQUEST', `bad project: ${p}`)
    return p
  }

  /** Сбросить кэш проекта после записи (комментарий, слияние). */
  private dropProject(conn: string, project: string): void {
    for (const k of this.cache.keys()) if (k.startsWith(`${conn}|`) && k.includes(`|${project}|`)) this.cache.delete(k)
  }

  projects(conn: string, search?: string, page?: number) {
    return this.read(conn, `projects|${search ?? ''}|${page ?? 1}`, false, (a) => a.projects({ search, page }))
  }

  projectInfo(conn: string, project: string, refresh?: boolean) {
    return this.read(conn, `project|${this.project(project)}|`, refresh, (a) => a.project(project))
  }

  mrs(conn: string, project: string, q: MrListQuery, refresh?: boolean) {
    return this.read(conn, `mrs|${this.project(project)}|${q.state}|${q.scope}|${q.search ?? ''}|${q.page ?? 1}`, refresh, (a) => a.mrs(project, q))
  }

  mr(conn: string, project: string, number: number, refresh?: boolean) {
    return this.read(conn, `mr|${this.project(project)}|${number}`, refresh, (a) => a.mr(project, number))
  }

  notes(conn: string, project: string, number: number) {
    return this.read(conn, `notes|${this.project(project)}|${number}`, true, (a) => a.notes(project, number))
  }

  async addNote(conn: string, project: string, number: number, body: string) {
    const note = await this.adapter(conn).addNote(this.project(project), number, body)
    this.dropProject(conn, project)
    return note
  }

  /**
   * Комментарий к строке диффа: как у слияния — main заново читает запрос, требует «открыт» и тот же head SHA, что
   * видел пользователь (иначе строка могла сместиться), и спрашивает окном Windows с файлом, строкой и текстом.
   */
  async addLineNote(conn: string, project: string, number: number, q: LineNoteInput): Promise<{ posted: boolean; note?: ForgeNote }> {
    const a = this.adapter(conn)
    const mr = await a.mr(this.project(project), number)
    if (mr.state !== 'opened') throw fail('FORGE_CONFLICT', t('Запрос уже не открыт — обновите вкладку'))
    if (mr.headSha.toLowerCase() !== q.sha.toLowerCase()) throw fail('FORGE_CONFLICT', t('В ветку запроса добавили коммиты — обновите вкладку: строки могли сместиться'))
    const c = this.store.get(conn)
    if (!(await this.confirmComment({ project, mr, path: q.path, line: q.line, side: q.side, body: q.body, server: c?.baseUrl ?? '', kind: c?.kind ?? 'gitlab' }))) return { posted: false }
    const note = await a.addLineNote(project, {
      number,
      body: q.body,
      path: q.path,
      oldPath: q.oldPath,
      side: q.side,
      line: q.line,
      oldLine: q.oldLine,
      headSha: mr.headSha,
      baseSha: mr.baseSha,
      startSha: mr.targetSha,
    })
    log.info(`forge: комментарий к строке в ${project}!${number}`)
    this.dropProject(conn, project)
    return { posted: true, note }
  }

  files(conn: string, project: string, number: number) {
    return this.read(conn, `files|${this.project(project)}|${number}`, false, (a) => a.files(project, number))
  }

  /**
   * Слить: main заново читает запрос, требует «открыт» и тот же head SHA, что видел пользователь, и спрашивает окном
   * Windows (его не подделать текстом с сервера). В запросе — sha: если ветку успели обновить, сервер откажет.
   */
  async merge(conn: string, project: string, number: number, sha: string, method: 'merge' | 'squash' | 'rebase', removeSource: boolean): Promise<{ merged: boolean; sha?: string }> {
    const a = this.adapter(conn)
    const mr = await a.mr(this.project(project), number)
    if (mr.state !== 'opened') throw fail('FORGE_CONFLICT', t('Запрос уже не открыт — обновите вкладку'))
    if (mr.headSha.toLowerCase() !== sha.toLowerCase()) throw fail('FORGE_CONFLICT', t('В ветку запроса добавили коммиты — обновите вкладку и посмотрите изменения ещё раз'))
    if (!mr.mergeMethods.includes(method)) throw fail('VALIDATION_FAILED', t('Этот способ слияния в проекте выключен'))
    const c = this.store.get(conn)
    if (!(await this.confirmMerge({ project, mr, method, removeSource, server: c?.baseUrl ?? '', kind: c?.kind ?? 'gitlab' }))) return { merged: false }
    const r = await a.merge(project, { number, sha, method, removeSource })
    log.info(`forge: слит запрос ${project}!${number} (${method}${removeSource ? ', ветка удалена' : ''})`)
    this.dropProject(conn, project)
    return { merged: true, ...(r.sha ? { sha: r.sha } : {}) }
  }

  async file(conn: string, project: string, ref: string, path: string): Promise<GitShowResult> {
    const r = await this.read(conn, `file|${this.project(project)}|${ref}|${path}`, false, (a) => a.file(project, ref, path))
    if (!r) return { text: '', missing: true, binary: false, encoding: 'utf8' }
    const binary = r.text.includes('\u0000')
    return { text: binary ? '' : r.text, missing: false, binary, encoding: 'utf8' }
  }

  tree(conn: string, project: string, ref: string, dir: string, refresh?: boolean) {
    return this.read(conn, `tree|${this.project(project)}|${ref}|${dir}`, refresh, (a) => a.tree(project, ref, dir))
  }

  branches(conn: string, project: string, search?: string, refresh?: boolean) {
    return this.read(conn, `branches|${this.project(project)}|${search ?? ''}`, refresh, (a) => a.branches(project, { search }))
  }

  commits(conn: string, project: string, ref?: string, page?: number) {
    return this.read(conn, `commits|${this.project(project)}|${ref ?? ''}|${page ?? 1}`, false, (a) => a.commits(project, { ref, page }))
  }

  commit(conn: string, project: string, sha: string) {
    return this.read(conn, `commit|${this.project(project)}|${sha}`, false, (a) => a.commit(project, sha))
  }

  compare(conn: string, project: string, base: string, head: string) {
    return this.read(conn, `compare|${this.project(project)}|${base}|${head}`, false, (a) => a.compare(project, base, head))
  }

  pushes(conn: string, project: string, refresh?: boolean) {
    return this.read(conn, `pushes|${this.project(project)}|`, refresh, (a) => a.pushes(project))
  }

  pipelines(conn: string, project: string, o: { ref?: string; mr?: number; sha?: string; page?: number }, refresh?: boolean) {
    return this.read(conn, `pipelines|${this.project(project)}|${o.ref ?? ''}|${o.mr ?? ''}|${o.sha ?? ''}|${o.page ?? 1}`, refresh, (a) => a.pipelines(project, o))
  }

  jobs(conn: string, project: string, pipelineId: number) {
    return this.read(conn, `jobs|${this.project(project)}|${pipelineId}`, true, (a) => a.jobs(project, pipelineId))
  }

  jobLog(conn: string, project: string, jobId: number) {
    return this.read(conn, `log|${this.project(project)}|${jobId}`, true, (a) => a.jobLog(project, jobId))
  }
}

export { ForgeError }

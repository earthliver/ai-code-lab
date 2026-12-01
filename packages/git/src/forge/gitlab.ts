import type { ForgeBranch, ForgeCommit, ForgeCompare, ForgeFileDiff, ForgeJob, ForgeMergeBlocker, ForgeMr, ForgeMrDetail, ForgeNote, ForgePage, ForgePipeline, ForgeProject, ForgePush, ForgeTreeEntry, ForgeUser } from '@efpat/shared/forge'
import type { ForgeAdapter, ForgeCheck, LineNoteRequest, MergeRequest, MrListQuery } from './adapter'
import type { ForgeEndpoint } from './endpoint'
import { ForgeError, ForgeHttp, type Fetcher } from './http'
import { capPatch, cleanLog, filePath, FILES_LIMIT, gitlabStatus, num, sortTree, str, titleOf, TREE_LIMIT, type J } from './normalize'
import { parseRemoteUrl } from '../remote'

/** GitLab API v4. Проект — полный путь `group/sub/proj` (в адресе — закодированный целиком). */
export class GitLabAdapter implements ForgeAdapter {
  private readonly http: ForgeHttp
  private me: Promise<J> | null = null

  constructor(
    private readonly e: ForgeEndpoint,
    token: string,
    fetch: Fetcher,
  ) {
    this.http = new ForgeHttp({ kind: 'gitlab', apiUrl: e.apiUrl, token, fetch })
  }

  private pid(path: string): string {
    return `/projects/${encodeURIComponent(path)}`
  }

  private user(u: J): ForgeUser {
    return { username: str(u?.username), name: str(u?.name) || str(u?.username) }
  }

  private whoami(): Promise<J> {
    this.me ??= this.http.get<J>('/user').catch((e) => {
      this.me = null
      throw e
    })
    return this.me
  }

  async check(signal?: AbortSignal): Promise<ForgeCheck> {
    const u = await this.http.get<J>('/user', undefined, { signal })
    this.me = Promise.resolve(u)
    let scopes: string[] | null = null
    let expiresAt: string | null = null
    try {
      const self = await this.http.get<J>('/personal_access_tokens/self', undefined, { signal })
      scopes = Array.isArray(self?.scopes) ? self.scopes.map(String) : null
      expiresAt = typeof self?.expires_at === 'string' ? self.expires_at : null
    } catch (e) {
      // старый GitLab (до 15.5) или токен другого вида — права неизвестны
      if ((e as ForgeError).code === 'CREDENTIAL_INVALID') throw e
    }
    let version: string | undefined
    try {
      version = str((await this.http.get<J>('/version', undefined, { signal }))?.version) || undefined
    } catch {
      // версию отдают не все роли
    }
    // ssh-хост бывает не тем, что веб (ssh.gitlab.example.com) — берём из адреса любого своего проекта
    const sshHosts = new Set([this.e.webHost])
    try {
      const ps = await this.http.get<J[]>('/projects', { membership: true, simple: true, per_page: 1 }, { signal })
      const host = parseRemoteUrl(str(ps?.[0]?.ssh_url_to_repo))?.host
      if (host) sshHosts.add(host)
    } catch {
      // проектов нет — останется веб-хост
    }
    return { user: this.user(u), scopes, expiresAt, canWrite: scopes === null || scopes.includes('api'), version, sshHosts: [...sshHosts] }
  }

  private project0(p: J): ForgeProject {
    const squash = str(p?.squash_option, 'default_off')
    return {
      fullPath: str(p?.path_with_namespace),
      name: str(p?.name),
      description: str(p?.description) || undefined,
      webUrl: str(p?.web_url),
      sshUrl: str(p?.ssh_url_to_repo),
      httpUrl: str(p?.http_url_to_repo),
      defaultBranch: str(p?.default_branch, 'main'),
      lastActivityAt: str(p?.last_activity_at) || undefined,
      archived: p?.archived === true,
      mergeMethods: squash === 'never' ? ['merge'] : ['merge', 'squash'],
      squashDefault: squash === 'never' ? 'never' : squash === 'always' ? 'always' : squash === 'default_on' ? 'on' : 'off',
      removeSourceDefault: p?.remove_source_branch_after_merge !== false,
    }
  }

  async projects(o: { search?: string; page?: number }): Promise<ForgePage<ForgeProject>> {
    const r = await this.http.pages<J>(
      '/projects',
      { membership: true, simple: true, order_by: 'last_activity_at', sort: 'desc', search: o.search?.trim() || undefined, search_namespaces: o.search?.trim() ? true : undefined },
      { perPage: 50, page: o.page },
    )
    return { items: r.items.map((p) => this.project0(p)), next: r.next }
  }

  async project(path: string): Promise<ForgeProject> {
    return this.project0(await this.http.get<J>(this.pid(path)))
  }

  private mr0(m: J): ForgeMr {
    return {
      number: num(m?.iid) ?? 0,
      title: str(m?.title),
      state: (['opened', 'closed', 'merged', 'locked'].includes(m?.state) ? m.state : 'opened') as ForgeMr['state'],
      draft: m?.draft === true || m?.work_in_progress === true,
      author: this.user(m?.author),
      source: str(m?.source_branch),
      target: str(m?.target_branch),
      fromFork: m?.source_project_id !== undefined && m?.source_project_id !== m?.target_project_id,
      createdAt: str(m?.created_at),
      updatedAt: str(m?.updated_at),
      webUrl: str(m?.web_url),
      ...(m?.head_pipeline?.status ? { pipeline: gitlabStatus(m.head_pipeline.status) } : {}),
      ...(num(m?.user_notes_count) !== undefined ? { comments: num(m.user_notes_count) } : {}),
    }
  }

  async mrs(path: string, q: MrListQuery): Promise<ForgePage<ForgeMr>> {
    const query: Record<string, string | number | boolean | undefined> = {
      state: q.state === 'all' ? undefined : q.state,
      scope: q.scope === 'mine' ? 'created_by_me' : q.scope === 'assigned' ? 'assigned_to_me' : 'all',
      order_by: 'updated_at',
      sort: 'desc',
      search: q.search?.trim() || undefined,
    }
    if (q.scope === 'review') query.reviewer_id = num((await this.whoami())?.id)
    const r = await this.http.pages<J>(`${this.pid(path)}/merge_requests`, query, { perPage: 30, page: q.page })
    return { items: r.items.map((m) => this.mr0(m)), next: r.next }
  }

  async mr(path: string, number: number): Promise<ForgeMrDetail> {
    const [m, project] = await Promise.all([this.http.get<J>(`${this.pid(path)}/merge_requests/${number}`), this.project(path)])
    let approvedBy: ForgeUser[] = []
    try {
      const a = await this.http.get<J>(`${this.pid(path)}/merge_requests/${number}/approvals`)
      approvedBy = Array.isArray(a?.approved_by) ? a.approved_by.map((x: J) => this.user(x?.user)) : []
    } catch {
      // одобрения есть не во всех редакциях
    }
    const base = this.mr0(m)
    const blockers = new Set<ForgeMergeBlocker>()
    const detailed = str(m?.detailed_merge_status)
    if (base.state !== 'opened') blockers.add('not_open')
    else if (detailed) {
      const map: Record<string, ForgeMergeBlocker | null> = {
        mergeable: null,
        conflict: 'conflict',
        broken_status: 'conflict',
        draft_status: 'draft',
        ci_must_pass: 'ci_failed',
        ci_still_running: 'ci_running',
        not_approved: 'not_approved',
        discussions_not_resolved: 'discussions',
        need_rebase: 'need_rebase',
        not_open: 'not_open',
        checking: 'checking',
        unchecked: 'checking',
        preparing: 'checking',
      }
      const b = detailed in map ? map[detailed] : 'other'
      if (b) blockers.add(b)
    } else {
      if (m?.has_conflicts) blockers.add('conflict')
      if (base.draft) blockers.add('draft')
      const ms = str(m?.merge_status)
      if (ms === 'checking' || ms === 'unchecked') blockers.add('checking')
      else if (ms === 'cannot_be_merged' && !blockers.size) blockers.add('other')
    }
    if (m?.user && m.user.can_merge === false) blockers.add('no_permission')
    const list = [...blockers]
    const mergeable = list.length === 0 ? 'yes' : list.every((b) => b === 'checking') ? 'checking' : 'no'
    return {
      ...base,
      ...(m?.head_pipeline?.status ? { pipeline: gitlabStatus(m.head_pipeline.status) } : {}),
      description: str(m?.description),
      headSha: str(m?.sha) || str(m?.diff_refs?.head_sha),
      baseSha: str(m?.diff_refs?.base_sha),
      targetSha: str(m?.diff_refs?.start_sha) || undefined,
      mergeable,
      blockers: list,
      rawStatus: detailed || str(m?.merge_status) || undefined,
      canMerge: mergeable === 'yes',
      approvedBy,
      reviewers: Array.isArray(m?.reviewers) ? m.reviewers.map((u: J) => this.user(u)) : [],
      labels: Array.isArray(m?.labels) ? m.labels.map(String) : [],
      ...(m?.merged_by ? { mergedBy: this.user(m.merged_by) } : {}),
      ...(m?.merged_at ? { mergedAt: str(m.merged_at) } : {}),
      mergeMethods: project.mergeMethods,
      squashDefault: m?.squash === true && project.squashDefault === 'off' ? 'on' : project.squashDefault,
      removeSourceDefault: m?.force_remove_source_branch === true || project.removeSourceDefault,
    }
  }

  private note0(n: J, thread?: string, resolved?: boolean): ForgeNote {
    const pos = n?.position
    return {
      id: String(n?.id ?? ''),
      author: this.user(n?.author),
      body: str(n?.body),
      createdAt: str(n?.created_at),
      system: n?.system === true,
      ...(thread ? { thread } : {}),
      ...(resolved !== undefined ? { resolved } : {}),
      ...(pos && (pos.new_path || pos.old_path) ? { position: { path: str(pos.new_path) || str(pos.old_path), line: num(pos.new_line) ?? num(pos.old_line) } } : {}),
    }
  }

  async notes(path: string, number: number): Promise<ForgeNote[]> {
    const r = await this.http.pages<J>(`${this.pid(path)}/merge_requests/${number}/discussions`, {}, { perPage: 100, maxPages: 5 })
    const out: ForgeNote[] = []
    for (const d of r.items) {
      const notes: J[] = Array.isArray(d?.notes) ? d.notes : []
      const thread = d?.individual_note ? undefined : str(d?.id) || undefined
      const resolved = notes.some((n) => n?.resolvable) ? notes.every((n) => !n?.resolvable || n?.resolved) : undefined
      for (const n of notes) out.push(this.note0(n, thread, resolved))
    }
    return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  async addNote(path: string, number: number, body: string): Promise<ForgeNote> {
    const r = await this.http.request<J>('POST', `${this.pid(path)}/merge_requests/${number}/notes`, { body: { body } })
    return this.note0(r.data)
  }

  /** Обсуждение у строки диффа: позиция — SHA запроса (diff_refs) и строка; у контекстной строки — обе стороны. */
  async addLineNote(path: string, q: LineNoteRequest): Promise<ForgeNote> {
    const position: Record<string, unknown> = {
      position_type: 'text',
      base_sha: q.baseSha,
      start_sha: q.startSha ?? q.baseSha,
      head_sha: q.headSha,
      old_path: q.oldPath,
      new_path: q.path,
    }
    if (q.side === 'old') position.old_line = q.line
    else {
      position.new_line = q.line
      if (q.oldLine !== undefined) position.old_line = q.oldLine
    }
    const r = await this.http.request<J>('POST', `${this.pid(path)}/merge_requests/${q.number}/discussions`, { body: { body: q.body, position } })
    const first = Array.isArray(r.data?.notes) ? r.data.notes[0] : undefined
    return this.note0(first, str(r.data?.id) || undefined)
  }

  private diff0(d: J): ForgeFileDiff {
    const patch = str(d?.diff)
    const binary = /^Binary files /m.test(patch) && !/^@@/m.test(patch)
    return capPatch({
      oldPath: str(d?.old_path),
      newPath: str(d?.new_path),
      status: d?.new_file ? 'added' : d?.deleted_file ? 'deleted' : d?.renamed_file ? 'renamed' : 'modified',
      binary,
      tooLarge: d?.too_large === true || (d?.collapsed === true && !patch),
      ...(patch && !binary ? { patch } : {}),
    })
  }

  async files(path: string, number: number): Promise<{ files: ForgeFileDiff[]; truncated: boolean }> {
    try {
      const r = await this.http.pages<J>(`${this.pid(path)}/merge_requests/${number}/diffs`, {}, { perPage: 50, maxPages: FILES_LIMIT / 50 })
      return { files: r.items.map((d) => this.diff0(d)), truncated: r.truncated }
    } catch (e) {
      // /diffs — с GitLab 15.7; раньше — /changes одним ответом
      if ((e as ForgeError).code !== 'FORGE_NOT_FOUND') throw e
      const c = await this.http.get<J>(`${this.pid(path)}/merge_requests/${number}/changes`)
      const list: J[] = Array.isArray(c?.changes) ? c.changes : []
      return { files: list.slice(0, FILES_LIMIT).map((d) => this.diff0(d)), truncated: list.length > FILES_LIMIT || c?.overflow === true }
    }
  }

  async merge(path: string, req: MergeRequest): Promise<{ sha?: string }> {
    const r = await this.http.request<J>('PUT', `${this.pid(path)}/merge_requests/${req.number}/merge`, {
      body: { sha: req.sha, squash: req.method === 'squash', should_remove_source_branch: req.removeSource },
    })
    return { sha: str(r.data?.merge_commit_sha) || str(r.data?.squash_commit_sha) || undefined }
  }

  async file(path: string, ref: string, file: string): Promise<{ text: string } | null> {
    // в пути файла GitLab требует закодировать и точки
    const enc = encodeURIComponent(filePath(file)).replace(/\./g, '%2E')
    try {
      return { text: await this.http.get<string>(`${this.pid(path)}/repository/files/${enc}/raw`, { ref }, { raw: true, maxBytes: 2 * 1024 * 1024, accept: '*/*' }) }
    } catch (e) {
      if ((e as ForgeError).code === 'FORGE_NOT_FOUND') return null
      throw e
    }
  }

  async tree(path: string, ref: string, dir: string): Promise<{ entries: ForgeTreeEntry[]; truncated: boolean } | null> {
    let r: { items: J[]; truncated: boolean }
    try {
      r = await this.http.pages<J>(`${this.pid(path)}/repository/tree`, { ref, path: filePath(dir, true) || undefined }, { perPage: 100, maxPages: TREE_LIMIT / 100 })
    } catch (e) {
      // нет такой папки или репозиторий пуст
      if ((e as ForgeError).code === 'FORGE_NOT_FOUND') return null
      throw e
    }
    const entries: ForgeTreeEntry[] = r.items.map((x) => ({
      name: str(x?.name),
      path: str(x?.path),
      // commit — подмодуль, 120000 — символическая ссылка
      type: x?.type === 'tree' ? 'dir' : x?.type === 'commit' ? 'submodule' : str(x?.mode) === '120000' ? 'symlink' : 'file',
    }))
    return { entries: sortTree(entries), truncated: r.truncated }
  }

  async branches(path: string, o: { search?: string }): Promise<ForgePage<ForgeBranch>> {
    const [r, open] = await Promise.all([
      this.http.pages<J>(`${this.pid(path)}/repository/branches`, { search: o.search?.trim() || undefined }, { perPage: 100, maxPages: 3 }),
      this.http.get<J[]>(`${this.pid(path)}/merge_requests`, { state: 'opened', per_page: 100 }).catch(() => [] as J[]),
    ])
    const mrOf = new Map<string, number>()
    for (const m of open ?? []) if (!m?.source_project_id || m.source_project_id === m.target_project_id) mrOf.set(str(m?.source_branch), num(m?.iid) ?? 0)
    const items: ForgeBranch[] = r.items.map((b) => ({
      name: str(b?.name),
      isDefault: b?.default === true,
      protected: b?.protected === true,
      merged: b?.merged === true,
      sha: str(b?.commit?.id),
      title: str(b?.commit?.title),
      author: str(b?.commit?.author_name),
      date: str(b?.commit?.committed_date) || str(b?.commit?.created_at),
      ...(mrOf.has(str(b?.name)) ? { mrNumber: mrOf.get(str(b?.name)) } : {}),
    }))
    items.sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || b.date.localeCompare(a.date))
    return { items, truncated: r.truncated }
  }

  private commit0(c: J): ForgeCommit {
    return {
      sha: str(c?.id),
      title: str(c?.title) || titleOf(str(c?.message)),
      message: str(c?.message) || undefined,
      author: str(c?.author_name),
      email: str(c?.author_email) || undefined,
      date: str(c?.authored_date) || str(c?.created_at),
      webUrl: str(c?.web_url),
      parents: Array.isArray(c?.parent_ids) ? c.parent_ids.map(String) : undefined,
    }
  }

  async commits(path: string, o: { ref?: string; page?: number }): Promise<ForgePage<ForgeCommit>> {
    const r = await this.http.pages<J>(`${this.pid(path)}/repository/commits`, { ref_name: o.ref || undefined }, { perPage: 50, page: o.page })
    return { items: r.items.map((c) => this.commit0(c)), next: r.next }
  }

  async commit(path: string, sha: string): Promise<{ commit: ForgeCommit; files: ForgeFileDiff[]; truncated: boolean }> {
    const [c, d] = await Promise.all([
      this.http.get<J>(`${this.pid(path)}/repository/commits/${encodeURIComponent(sha)}`),
      this.http.pages<J>(`${this.pid(path)}/repository/commits/${encodeURIComponent(sha)}/diff`, {}, { perPage: 100, maxPages: 3 }),
    ])
    return { commit: this.commit0(c), files: d.items.map((x) => this.diff0(x)), truncated: d.truncated }
  }

  async compare(path: string, base: string, head: string): Promise<ForgeCompare> {
    const [fwd, back] = await Promise.all([
      this.http.get<J>(`${this.pid(path)}/repository/compare`, { from: base, to: head, straight: false }),
      this.http.get<J>(`${this.pid(path)}/repository/compare`, { from: head, to: base, straight: false }).catch(() => null),
    ])
    const commits: J[] = Array.isArray(fwd?.commits) ? fwd.commits : []
    const diffs: J[] = Array.isArray(fwd?.diffs) ? fwd.diffs : []
    return {
      ahead: commits.length,
      behind: Array.isArray(back?.commits) ? back.commits.length : 0,
      commits: commits.slice(-100).reverse().map((c) => this.commit0(c)),
      files: diffs.slice(0, FILES_LIMIT).map((d) => this.diff0(d)),
      truncated: diffs.length > FILES_LIMIT || commits.length > 100,
    }
  }

  async pushes(path: string): Promise<ForgePush[]> {
    const list = await this.http.get<J[]>(`${this.pid(path)}/events`, { action: 'pushed', per_page: 50 })
    return (list ?? [])
      .filter((e) => e?.push_data)
      .map((e) => {
        const p = e.push_data
        const action = str(p?.action)
        return {
          actor: str(e?.author?.name) || str(e?.author_username),
          ref: str(p?.ref),
          kind: action === 'created' ? 'create' : action === 'removed' ? 'delete' : 'push',
          before: str(p?.commit_from) || undefined,
          after: str(p?.commit_to) || undefined,
          count: num(p?.commit_count),
          title: str(p?.commit_title) || undefined,
          at: str(e?.created_at),
        } satisfies ForgePush
      })
  }

  private pipeline0(p: J): ForgePipeline {
    return {
      id: num(p?.id) ?? 0,
      status: gitlabStatus(p?.status),
      ref: str(p?.ref),
      sha: str(p?.sha),
      event: str(p?.source) || undefined,
      name: str(p?.name) || undefined,
      createdAt: str(p?.created_at),
      durationSec: num(p?.duration),
      webUrl: str(p?.web_url),
    }
  }

  async pipelines(path: string, o: { ref?: string; mr?: number; sha?: string; page?: number }): Promise<ForgePage<ForgePipeline>> {
    if (o.mr) {
      const r = await this.http.pages<J>(`${this.pid(path)}/merge_requests/${o.mr}/pipelines`, {}, { perPage: 20, page: o.page })
      return { items: r.items.map((p) => this.pipeline0(p)), next: r.next }
    }
    const r = await this.http.pages<J>(`${this.pid(path)}/pipelines`, { ref: o.ref || undefined, sha: o.sha || undefined, order_by: 'id', sort: 'desc' }, { perPage: 20, page: o.page })
    return { items: r.items.map((p) => this.pipeline0(p)), next: r.next }
  }

  async jobs(path: string, pipelineId: number): Promise<ForgeJob[]> {
    const [jobs, bridges] = await Promise.all([
      this.http.pages<J>(`${this.pid(path)}/pipelines/${pipelineId}/jobs`, {}, { perPage: 100, maxPages: 3 }),
      this.http.get<J[]>(`${this.pid(path)}/pipelines/${pipelineId}/bridges`, { per_page: 100 }).catch(() => [] as J[]),
    ])
    const map = (j: J, hasLog: boolean): ForgeJob => ({
      id: num(j?.id) ?? 0,
      name: str(j?.name),
      stage: str(j?.stage) || undefined,
      status: gitlabStatus(j?.status),
      durationSec: num(j?.duration) !== undefined ? Math.round(j.duration) : undefined,
      allowFailure: j?.allow_failure === true,
      webUrl: str(j?.web_url),
      hasLog,
    })
    return [...jobs.items.map((j) => map(j, true)), ...(bridges ?? []).map((j) => map(j, false))]
  }

  async jobLog(path: string, jobId: number): Promise<{ text: string; truncated: boolean } | null> {
    const raw = await this.http.get<string>(`${this.pid(path)}/jobs/${jobId}/trace`, undefined, { raw: true, maxBytes: 8 * 1024 * 1024, accept: 'text/plain' })
    return cleanLog(raw)
  }
}

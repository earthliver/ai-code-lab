import type { ForgeBranch, ForgeCommit, ForgeCompare, ForgeFileDiff, ForgeJob, ForgeMergeBlocker, ForgeMr, ForgeMrDetail, ForgeNote, ForgePage, ForgePipeline, ForgeProject, ForgePush, ForgeTreeEntry, ForgeUser } from '@efpat/shared/forge'
import type { ForgeAdapter, ForgeCheck, LineNoteRequest, MergeRequest, MrListQuery } from './adapter'
import type { ForgeEndpoint } from './endpoint'
import { ForgeError, ForgeHttp, type Fetcher } from './http'
import { capPatch, filePath, FILES_LIMIT, githubStatus, num, secondsBetween, sortTree, str, titleOf, TREE_LIMIT, type J } from './normalize'

const PROJECT_PAGES = 5

/** GitHub REST (github.com и Enterprise). Проект — `owner/repo`. */
export class GitHubAdapter implements ForgeAdapter {
  private readonly http: ForgeHttp
  private readonly gql: ForgeHttp | null

  constructor(
    private readonly e: ForgeEndpoint,
    token: string,
    fetch: Fetcher,
  ) {
    this.http = new ForgeHttp({ kind: 'github', apiUrl: e.apiUrl, token, fetch })
    // GraphQL: api.github.com/graphql или <хост>/api/graphql — свой клиент с тем же токеном и той же защитой адреса
    this.gql = e.graphqlUrl ? new ForgeHttp({ kind: 'github', apiUrl: e.graphqlUrl.replace(/\/graphql$/, ''), token, fetch }) : null
  }

  private rid(path: string): string {
    const [owner, ...rest] = path.split('/')
    if (!owner || rest.length !== 1) throw new ForgeError('BAD_REQUEST', `bad repo: ${path}`)
    return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(rest[0]!)}`
  }

  private user(u: J): ForgeUser {
    return { username: str(u?.login), name: str(u?.name) || str(u?.login) }
  }

  async check(signal?: AbortSignal): Promise<ForgeCheck> {
    const r = await this.http.request<J>('GET', '/user', { signal })
    const header = r.headers.get('x-oauth-scopes')
    const scopes = header === null ? null : header.split(',').map((s) => s.trim()).filter(Boolean)
    const exp = r.headers.get('github-authentication-token-expiration')
    const expiresAt = exp ? new Date(exp.replace(' UTC', 'Z').replace(/^(\S+) /, '$1T')).toISOString() : null
    const sshHosts = this.e.webHost === 'github.com' ? ['github.com', 'ssh.github.com'] : [this.e.webHost]
    return {
      user: this.user(r.data),
      scopes,
      expiresAt: expiresAt && !expiresAt.startsWith('Invalid') ? expiresAt : null,
      canWrite: scopes === null || scopes.includes('repo') || scopes.includes('public_repo'),
      version: r.headers.get('x-github-enterprise-version') ?? undefined,
      sshHosts,
    }
  }

  private project0(p: J): ForgeProject {
    const merge = p?.allow_merge_commit !== false
    const squash = p?.allow_squash_merge !== false
    const rebase = p?.allow_rebase_merge !== false
    const methods = [merge ? 'merge' : null, squash ? 'squash' : null, rebase ? 'rebase' : null].filter(Boolean) as ForgeProject['mergeMethods']
    return {
      fullPath: str(p?.full_name),
      name: str(p?.name),
      description: str(p?.description) || undefined,
      webUrl: str(p?.html_url),
      sshUrl: str(p?.ssh_url),
      httpUrl: str(p?.clone_url),
      defaultBranch: str(p?.default_branch, 'main'),
      lastActivityAt: str(p?.pushed_at) || undefined,
      archived: p?.archived === true,
      mergeMethods: methods.length ? methods : ['merge'],
      squashDefault: !squash ? 'never' : !merge && !rebase ? 'always' : 'off',
      removeSourceDefault: p?.delete_branch_on_merge === true,
    }
  }

  async projects(o: { search?: string; page?: number }): Promise<ForgePage<ForgeProject>> {
    const q = { affiliation: 'owner,collaborator,organization_member', sort: 'pushed' }
    const search = o.search?.trim().toLowerCase()
    if (!search) {
      const r = await this.http.pages<J>('/user/repos', q, { perPage: 100, page: o.page })
      return { items: r.items.map((p) => this.project0(p)), next: r.next }
    }
    // поиска по своим репозиториям в REST нет — фильтруем первые страницы списка
    const r = await this.http.pages<J>('/user/repos', q, { perPage: 100, maxPages: PROJECT_PAGES })
    return { items: r.items.filter((p) => str(p?.full_name).toLowerCase().includes(search)).map((p) => this.project0(p)), truncated: r.truncated }
  }

  async project(path: string): Promise<ForgeProject> {
    return this.project0(await this.http.get<J>(this.rid(path)))
  }

  private pull0(p: J): ForgeMr {
    const merged = !!p?.merged_at || p?.merged === true
    return {
      number: num(p?.number) ?? 0,
      title: str(p?.title),
      state: merged ? 'merged' : p?.state === 'open' ? 'opened' : 'closed',
      draft: p?.draft === true,
      author: this.user(p?.user),
      source: str(p?.head?.ref),
      target: str(p?.base?.ref),
      fromFork: !!p?.head?.repo && p.head.repo.full_name !== p?.base?.repo?.full_name,
      createdAt: str(p?.created_at),
      updatedAt: str(p?.updated_at),
      webUrl: str(p?.html_url),
      ...(num(p?.comments) !== undefined ? { comments: num(p.comments) } : {}),
    }
  }

  async mrs(path: string, q: MrListQuery): Promise<ForgePage<ForgeMr>> {
    // открытые/все без фильтра «мои» — список PR; слитые, закрытые и «мои/назначены/ревью» — через поиск
    if (q.scope === 'all' && (q.state === 'opened' || q.state === 'all') && !q.search?.trim()) {
      const r = await this.http.pages<J>(`${this.rid(path)}/pulls`, { state: q.state === 'opened' ? 'open' : 'all', sort: 'updated', direction: 'desc' }, { perPage: 30, page: q.page })
      return { items: r.items.map((p) => this.pull0(p)), next: r.next }
    }
    const terms = [`repo:${path}`, 'is:pr']
    if (q.state === 'opened') terms.push('is:open')
    else if (q.state === 'merged') terms.push('is:merged')
    else if (q.state === 'closed') terms.push('is:closed', 'is:unmerged')
    if (q.scope === 'mine') terms.push('author:@me')
    else if (q.scope === 'assigned') terms.push('assignee:@me')
    else if (q.scope === 'review') terms.push('review-requested:@me')
    if (q.search?.trim()) terms.push(q.search.trim().replace(/[^\p{L}\p{N}\s._-]/gu, ' '))
    const page = q.page ?? 1
    const r = await this.http.request<J>('GET', '/search/issues', { query: { q: terms.join(' '), sort: 'updated', order: 'desc', per_page: 30, page } })
    const items: J[] = Array.isArray(r.data?.items) ? r.data.items : []
    const total = num(r.data?.total_count) ?? 0
    return {
      items: items.map((i) => ({
        number: num(i?.number) ?? 0,
        title: str(i?.title),
        state: i?.pull_request?.merged_at ? 'merged' : i?.state === 'open' ? 'opened' : 'closed',
        draft: i?.draft === true,
        author: this.user(i?.user),
        // в ответе поиска веток нет — они видны во вкладке запроса
        source: '',
        target: '',
        fromFork: false,
        createdAt: str(i?.created_at),
        updatedAt: str(i?.updated_at),
        webUrl: str(i?.html_url),
        ...(num(i?.comments) !== undefined ? { comments: num(i.comments) } : {}),
      })),
      next: page * 30 < Math.min(total, 1000) ? page + 1 : undefined,
    }
  }

  async mr(path: string, number: number): Promise<ForgeMrDetail> {
    let p = await this.http.get<J>(`${this.rid(path)}/pulls/${number}`)
    // mergeable вычисляется в фоне: null — ещё считается, спросим ещё пару раз
    for (let i = 0; i < 3 && p?.state === 'open' && p?.mergeable === null; i++) {
      await new Promise((r) => setTimeout(r, 1500))
      p = await this.http.get<J>(`${this.rid(path)}/pulls/${number}`)
    }
    const [repo, reviews, mb] = await Promise.all([
      this.http.get<J>(this.rid(path)),
      this.http.get<J[]>(`${this.rid(path)}/pulls/${number}/reviews`, { per_page: 100 }).catch(() => [] as J[]),
      this.http.get<J>(`${this.rid(path)}/compare/${encodeURIComponent(str(p?.base?.sha))}...${encodeURIComponent(str(p?.head?.sha))}`, { per_page: 1 }).catch(() => null),
    ])
    const project = this.project0(repo)
    const base = this.pull0(p)
    const blockers = new Set<ForgeMergeBlocker>()
    const ms = str(p?.mergeable_state)
    if (base.state !== 'opened') blockers.add('not_open')
    else {
      if (base.draft || ms === 'draft') blockers.add('draft')
      if (p?.mergeable === false || ms === 'dirty') blockers.add('conflict')
      if (ms === 'behind') blockers.add('need_rebase')
      if (ms === 'blocked') blockers.add('other')
      if (p?.mergeable === null || ms === 'unknown') blockers.add('checking')
      if (repo?.permissions && repo.permissions.push !== true) blockers.add('no_permission')
    }
    const list = [...blockers]
    const mergeable = list.length === 0 ? 'yes' : list.every((b) => b === 'checking') ? 'checking' : 'no'
    // последнее решение каждого ревьюера
    const last = new Map<string, J>()
    for (const r of reviews ?? []) if (r?.user?.login && r?.state !== 'COMMENTED') last.set(r.user.login, r)
    return {
      ...base,
      description: str(p?.body),
      headSha: str(p?.head?.sha),
      baseSha: str(mb?.merge_base_commit?.sha) || str(p?.base?.sha),
      targetSha: str(p?.base?.sha) || undefined,
      mergeable,
      blockers: list,
      rawStatus: ms || undefined,
      canMerge: mergeable === 'yes',
      approvedBy: [...last.values()].filter((r) => r.state === 'APPROVED').map((r) => this.user(r.user)),
      reviewers: Array.isArray(p?.requested_reviewers) ? p.requested_reviewers.map((u: J) => this.user(u)) : [],
      labels: Array.isArray(p?.labels) ? p.labels.map((l: J) => str(l?.name)).filter(Boolean) : [],
      ...(p?.merged_by ? { mergedBy: this.user(p.merged_by) } : {}),
      ...(p?.merged_at ? { mergedAt: str(p.merged_at) } : {}),
      comments: (num(p?.comments) ?? 0) + (num(p?.review_comments) ?? 0),
      mergeMethods: project.mergeMethods,
      squashDefault: project.squashDefault,
      removeSourceDefault: project.removeSourceDefault,
    }
  }

  async notes(path: string, number: number): Promise<ForgeNote[]> {
    const [issue, inline, reviews] = await Promise.all([
      this.http.pages<J>(`${this.rid(path)}/issues/${number}/comments`, {}, { perPage: 100, maxPages: 5 }),
      this.http.pages<J>(`${this.rid(path)}/pulls/${number}/comments`, {}, { perPage: 100, maxPages: 5 }),
      this.http.get<J[]>(`${this.rid(path)}/pulls/${number}/reviews`, { per_page: 100 }).catch(() => [] as J[]),
    ])
    const out: ForgeNote[] = [
      ...issue.items.map((c) => ({ id: `c${str(String(c?.id))}`, author: this.user(c?.user), body: str(c?.body), createdAt: str(c?.created_at), system: false })),
      ...inline.items.map((c) => ({
        id: `r${str(String(c?.id))}`,
        author: this.user(c?.user),
        body: str(c?.body),
        createdAt: str(c?.created_at),
        system: false,
        thread: String(c?.in_reply_to_id ?? c?.id ?? ''),
        position: { path: str(c?.path), line: num(c?.line) ?? num(c?.original_line) },
      })),
      ...(reviews ?? [])
        .filter((r) => str(r?.body).trim())
        .map((r) => ({ id: `v${str(String(r?.id))}`, author: this.user(r?.user), body: str(r?.body), createdAt: str(r?.submitted_at), system: false })),
    ]
    return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  async addNote(path: string, number: number, body: string): Promise<ForgeNote> {
    const r = await this.http.request<J>('POST', `${this.rid(path)}/issues/${number}/comments`, { body: { body } })
    return { id: `c${String(r.data?.id ?? '')}`, author: this.user(r.data?.user), body: str(r.data?.body), createdAt: str(r.data?.created_at), system: false }
  }

  /** Комментарий ревью к строке: коммит — head запроса, сторона — RIGHT (новая версия) или LEFT (удалённая строка). */
  async addLineNote(path: string, q: LineNoteRequest): Promise<ForgeNote> {
    const r = await this.http.request<J>('POST', `${this.rid(path)}/pulls/${q.number}/comments`, {
      body: { body: q.body, commit_id: q.headSha, path: q.path, line: q.line, side: q.side === 'old' ? 'LEFT' : 'RIGHT' },
    })
    const c = r.data
    return {
      id: `r${String(c?.id ?? '')}`,
      author: this.user(c?.user),
      body: str(c?.body),
      createdAt: str(c?.created_at),
      system: false,
      thread: String(c?.in_reply_to_id ?? c?.id ?? ''),
      position: { path: str(c?.path), line: num(c?.line) ?? num(c?.original_line) },
    }
  }

  private file0(f: J): ForgeFileDiff {
    const status = str(f?.status)
    const patch = str(f?.patch)
    const changes = num(f?.changes) ?? 0
    return capPatch({
      oldPath: str(f?.previous_filename) || str(f?.filename),
      newPath: str(f?.filename),
      status: status === 'added' ? 'added' : status === 'removed' ? 'deleted' : status === 'renamed' ? 'renamed' : 'modified',
      // патча нет: изменений нет (двоичный) или он слишком большой
      binary: !patch && changes === 0 && status !== 'renamed',
      tooLarge: !patch && changes > 0,
      ...(patch ? { patch } : {}),
      additions: num(f?.additions),
      deletions: num(f?.deletions),
    })
  }

  async files(path: string, number: number): Promise<{ files: ForgeFileDiff[]; truncated: boolean }> {
    const r = await this.http.pages<J>(`${this.rid(path)}/pulls/${number}/files`, {}, { perPage: 100, maxPages: FILES_LIMIT / 100 })
    return { files: r.items.map((f) => this.file0(f)), truncated: r.truncated }
  }

  async merge(path: string, req: MergeRequest): Promise<{ sha?: string }> {
    const pr = await this.http.get<J>(`${this.rid(path)}/pulls/${req.number}`)
    const r = await this.http.request<J>('PUT', `${this.rid(path)}/pulls/${req.number}/merge`, { body: { sha: req.sha, merge_method: req.method } })
    // ветку удаляем сами, только свою (не из форка) и если сервер не удалит её сам
    const ownBranch = pr?.head?.repo?.full_name === pr?.base?.repo?.full_name
    if (req.removeSource && ownBranch && str(pr?.head?.ref)) {
      const ref = str(pr.head.ref).split('/').map(encodeURIComponent).join('/')
      await this.http.request('DELETE', `${this.rid(path)}/git/refs/heads/${ref}`).catch(() => undefined)
    }
    return { sha: str(r.data?.sha) || undefined }
  }

  async file(path: string, ref: string, file: string): Promise<{ text: string } | null> {
    // сегменты «.» и «..» encodeURIComponent не трогает — их отсекает filePath
    const enc = filePath(file).split('/').map(encodeURIComponent).join('/')
    try {
      return { text: await this.http.get<string>(`${this.rid(path)}/contents/${enc}`, { ref }, { raw: true, maxBytes: 2 * 1024 * 1024, accept: 'application/vnd.github.raw+json' }) }
    } catch (e) {
      if ((e as ForgeError).code === 'FORGE_NOT_FOUND') return null
      throw e
    }
  }

  async tree(path: string, ref: string, dir: string): Promise<{ entries: ForgeTreeEntry[]; truncated: boolean } | null> {
    const enc = filePath(dir, true).split('/').filter(Boolean).map(encodeURIComponent).join('/')
    let list: J
    try {
      list = await this.http.get<J>(`${this.rid(path)}/contents${enc ? `/${enc}` : ''}`, { ref })
    } catch (e) {
      // нет такой папки или репозиторий пуст
      if ((e as ForgeError).code === 'FORGE_NOT_FOUND') return null
      throw e
    }
    // путь указал на файл — ответ объектом, а не списком
    if (!Array.isArray(list)) return null
    const entries: ForgeTreeEntry[] = list.slice(0, TREE_LIMIT).map((x: J) => ({
      name: str(x?.name),
      path: str(x?.path),
      // в списке папки GitHub отдаёт подмодуль как file без download_url
      type: x?.type === 'dir' ? 'dir' : x?.type === 'symlink' ? 'symlink' : x?.type === 'submodule' || (x?.type === 'file' && x?.download_url === null) ? 'submodule' : 'file',
      ...(num(x?.size) !== undefined && x?.type === 'file' ? { size: num(x.size) } : {}),
    }))
    return { entries: sortTree(entries), truncated: list.length > TREE_LIMIT }
  }

  async branches(path: string, o: { search?: string }): Promise<ForgePage<ForgeBranch>> {
    const [owner, name] = path.split('/')
    const open = await this.http.get<J[]>(`${this.rid(path)}/pulls`, { state: 'open', per_page: 100 }).catch(() => [] as J[])
    const mrOf = new Map<string, number>()
    for (const p of open ?? []) if (p?.head?.repo?.full_name === path) mrOf.set(str(p?.head?.ref), num(p?.number) ?? 0)
    const search = o.search?.trim().toLowerCase()
    let items: ForgeBranch[] = []
    let truncated = false
    try {
      if (!this.gql) throw new Error('no graphql')
      // один запрос вместо запроса на каждую ветку: дата и автор последнего коммита
      const q =
        'query($owner:String!,$name:String!){repository(owner:$owner,name:$name){defaultBranchRef{name} refs(refPrefix:"refs/heads/",first:100,orderBy:{field:TAG_COMMIT_DATE,direction:DESC}){totalCount nodes{name target{... on Commit{oid messageHeadline committedDate author{name}}}}}}}'
      const r = await this.gql.request<J>('POST', '/graphql', { body: { query: q, variables: { owner, name } } })
      const repo = r.data?.data?.repository
      if (!repo) throw new Error(str(r.data?.errors?.[0]?.message, 'graphql'))
      const def = str(repo.defaultBranchRef?.name)
      const nodes: J[] = Array.isArray(repo.refs?.nodes) ? repo.refs.nodes : []
      truncated = (num(repo.refs?.totalCount) ?? 0) > nodes.length
      items = nodes.map((n) => ({
        name: str(n?.name),
        isDefault: str(n?.name) === def,
        protected: false,
        sha: str(n?.target?.oid),
        title: str(n?.target?.messageHeadline),
        author: str(n?.target?.author?.name),
        date: str(n?.target?.committedDate),
      }))
    } catch {
      // запасной путь: REST без даты и автора (на каждую ветку — отдельный запрос, его не делаем)
      const [repo, r] = await Promise.all([this.http.get<J>(this.rid(path)), this.http.pages<J>(`${this.rid(path)}/branches`, {}, { perPage: 100, maxPages: 3 })])
      truncated = r.truncated
      items = r.items.map((b) => ({ name: str(b?.name), isDefault: str(b?.name) === str(repo?.default_branch), protected: b?.protected === true, sha: str(b?.commit?.sha), title: '', author: '', date: '' }))
    }
    items = items.filter((b) => !search || b.name.toLowerCase().includes(search)).map((b) => (mrOf.has(b.name) ? { ...b, mrNumber: mrOf.get(b.name) } : b))
    items.sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || b.date.localeCompare(a.date))
    return { items, truncated }
  }

  private commit0(c: J): ForgeCommit {
    const message = str(c?.commit?.message)
    return {
      sha: str(c?.sha),
      title: titleOf(message),
      message: message || undefined,
      author: str(c?.commit?.author?.name) || str(c?.author?.login),
      email: str(c?.commit?.author?.email) || undefined,
      date: str(c?.commit?.author?.date) || str(c?.commit?.committer?.date),
      webUrl: str(c?.html_url),
      parents: Array.isArray(c?.parents) ? c.parents.map((p: J) => str(p?.sha)) : undefined,
    }
  }

  async commits(path: string, o: { ref?: string; page?: number }): Promise<ForgePage<ForgeCommit>> {
    const r = await this.http.pages<J>(`${this.rid(path)}/commits`, { sha: o.ref || undefined }, { perPage: 50, page: o.page })
    return { items: r.items.map((c) => this.commit0(c)), next: r.next }
  }

  async commit(path: string, sha: string): Promise<{ commit: ForgeCommit; files: ForgeFileDiff[]; truncated: boolean }> {
    const c = await this.http.get<J>(`${this.rid(path)}/commits/${encodeURIComponent(sha)}`)
    const files: J[] = Array.isArray(c?.files) ? c.files : []
    return { commit: this.commit0(c), files: files.slice(0, FILES_LIMIT).map((f) => this.file0(f)), truncated: files.length > FILES_LIMIT }
  }

  async compare(path: string, base: string, head: string): Promise<ForgeCompare> {
    const c = await this.http.get<J>(`${this.rid(path)}/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`, { per_page: 100 })
    const commits: J[] = Array.isArray(c?.commits) ? c.commits : []
    const files: J[] = Array.isArray(c?.files) ? c.files : []
    return {
      ahead: num(c?.ahead_by) ?? commits.length,
      behind: num(c?.behind_by) ?? 0,
      commits: commits.slice(-100).reverse().map((x) => this.commit0(x)),
      files: files.slice(0, FILES_LIMIT).map((f) => this.file0(f)),
      truncated: files.length > FILES_LIMIT || (num(c?.total_commits) ?? 0) > commits.length,
    }
  }

  async pushes(path: string): Promise<ForgePush[]> {
    try {
      const list = await this.http.get<J[]>(`${this.rid(path)}/activity`, { per_page: 50 })
      return (list ?? []).map((a) => {
        const type = str(a?.activity_type)
        return {
          actor: str(a?.actor?.login),
          ref: str(a?.ref).replace(/^refs\/heads\//, ''),
          kind: type === 'force_push' ? 'force_push' : type === 'branch_creation' ? 'create' : type === 'branch_deletion' ? 'delete' : 'push',
          before: str(a?.before) || undefined,
          after: str(a?.after) || undefined,
          at: str(a?.timestamp),
        } satisfies ForgePush
      })
    } catch (e) {
      if ((e as ForgeError).code !== 'FORGE_NOT_FOUND') throw e
      // старый Enterprise без /activity — события репозитория
      const ev = await this.http.get<J[]>(`${this.rid(path)}/events`, { per_page: 50 })
      return (ev ?? [])
        .filter((x) => x?.type === 'PushEvent' || ((x?.type === 'CreateEvent' || x?.type === 'DeleteEvent') && x?.payload?.ref_type === 'branch'))
        .map((x) => ({
          actor: str(x?.actor?.login),
          ref: str(x?.payload?.ref).replace(/^refs\/heads\//, ''),
          kind: x.type === 'CreateEvent' ? 'create' : x.type === 'DeleteEvent' ? 'delete' : 'push',
          before: str(x?.payload?.before) || undefined,
          after: str(x?.payload?.head) || undefined,
          count: num(x?.payload?.size),
          at: str(x?.created_at),
        }))
    }
  }

  async pipelines(path: string, o: { ref?: string; mr?: number; sha?: string; page?: number }): Promise<ForgePage<ForgePipeline>> {
    let sha = o.sha
    if (o.mr && !sha) sha = str((await this.http.get<J>(`${this.rid(path)}/pulls/${o.mr}`))?.head?.sha) || undefined
    const page = o.page ?? 1
    const r = await this.http.get<J>(`${this.rid(path)}/actions/runs`, { branch: o.mr ? undefined : o.ref || undefined, head_sha: sha, per_page: 20, page })
    const runs: J[] = Array.isArray(r?.workflow_runs) ? r.workflow_runs : []
    const total = num(r?.total_count) ?? 0
    return {
      items: runs.map((w) => ({
        id: num(w?.id) ?? 0,
        status: githubStatus(w?.status, w?.conclusion),
        ref: str(w?.head_branch),
        sha: str(w?.head_sha),
        event: str(w?.event) || undefined,
        name: str(w?.name) || str(w?.display_title) || undefined,
        createdAt: str(w?.created_at),
        durationSec: w?.status === 'completed' ? secondsBetween(w?.run_started_at, w?.updated_at) : undefined,
        webUrl: str(w?.html_url),
      })),
      next: page * 20 < total ? page + 1 : undefined,
    }
  }

  async jobs(path: string, pipelineId: number): Promise<ForgeJob[]> {
    const r = await this.http.get<J>(`${this.rid(path)}/actions/runs/${pipelineId}/jobs`, { per_page: 100 })
    const jobs: J[] = Array.isArray(r?.jobs) ? r.jobs : []
    return jobs.map((j) => ({
      id: num(j?.id) ?? 0,
      name: str(j?.name),
      status: githubStatus(j?.status, j?.conclusion),
      durationSec: secondsBetween(j?.started_at, j?.completed_at),
      webUrl: str(j?.html_url),
      // журнал отдаётся перенаправлением на хранилище — только в браузере
      hasLog: false,
    }))
  }

  async jobLog(): Promise<null> {
    return null
  }
}

import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

/**
 * Подделка GitLab API v4 для модульных тестов и e2e: 127.0.0.1, свой токен, запись запросов.
 * Данные — по-английски (e2e на английском интерфейсе ловит кириллицу на экране).
 */

export const FAKE_GITLAB_TOKEN = 'glpat-e2eFakeToken0123456789'

export interface FakeRequest {
  method: string
  path: string
  query: Record<string, string>
  token: string | null
  body?: unknown
}

export interface FakeGitLab {
  url: string
  /** ssh-хост проектов: адреса клонов — git@<sshHost>:grp/proj.git */
  sshHost: string
  requests: FakeRequest[]
  /** что ушло в «Слить» и «Комментарий» */
  merges: { project: string; iid: number; body: unknown }[]
  notes: { project: string; iid: number; body: string }[]
  /** комментарии к строкам диффа (POST /discussions с position) */
  lineNotes: { project: string; iid: number; body: string; position: Record<string, unknown> }[]
  /** перенаправлять все запросы сюда (проверка: токен не уходит) */
  redirectTo: string | null
  state: { mrState: 'opened' | 'merged'; headSha: string }
  close(): Promise<void>
}

const PROJECT = 'grp/proj'
/** Дерево репозитория подделки: папки, файлы, подмодуль; README — markdown с относительной ссылкой. */
const TREE: Record<string, { name: string; type: 'tree' | 'blob' | 'commit'; mode?: string }[]> = {
  '': [
    { name: 'src', type: 'tree' },
    { name: 'README.md', type: 'blob' },
    { name: 'docs', type: 'tree' },
    { name: 'logo.png', type: 'blob' },
    { name: 'vendor', type: 'commit', mode: '160000' },
  ],
  docs: [{ name: 'guide.md', type: 'blob' }],
  src: [{ name: 'app.ts', type: 'blob' }],
}
const FILES: Record<string, string> = {
  'README.md': '# Demo project\n\nRead the [guide](docs/guide.md) before you start.\n',
  'docs/guide.md': '# Guide\n\nStep one: run the tests.\n',
  'logo.png': '\u0089PNG\r\n\u001a\n\u0000\u0000\u0000\rIHDR',
}
const HEAD = 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0'
const BASE = 'b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0a1'

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const text = typeof body === 'string' ? body : JSON.stringify(body)
  res.writeHead(status, { 'Content-Type': typeof body === 'string' ? 'text/plain' : 'application/json', ...headers })
  res.end(text)
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c as Buffer)
  const s = Buffer.concat(chunks).toString('utf8')
  if (!s) return undefined
  try {
    return JSON.parse(s)
  } catch {
    return s
  }
}

export async function startFakeGitLab(o: { sshHost?: string; projects?: number } = {}): Promise<FakeGitLab> {
  const sshHost = o.sshHost ?? 'gitlab.e2e.test'
  const requests: FakeRequest[] = []
  const merges: FakeGitLab['merges'] = []
  const notes: FakeGitLab['notes'] = []
  const lineNotes: FakeGitLab['lineNotes'] = []
  const state: FakeGitLab['state'] = { mrState: 'opened', headSha: HEAD }
  let redirectTo: string | null = null
  const count = o.projects ?? 3
  const user = { id: 7, username: 'e2e', name: 'E2E User' }
  const other = { id: 8, username: 'colleague', name: 'Colleague Dev' }
  let base = ''
  const project = (i: number) => {
    const path = i === 0 ? PROJECT : `grp/proj${i}`
    return {
      id: 100 + i,
      name: i === 0 ? 'proj' : `proj${i}`,
      path_with_namespace: path,
      description: 'Demo project',
      web_url: `${base}/${path}`,
      ssh_url_to_repo: `git@${sshHost}:${path}.git`,
      http_url_to_repo: `${base}/${path}.git`,
      default_branch: 'main',
      last_activity_at: '2026-11-05T10:00:00Z',
      squash_option: 'default_off',
      remove_source_branch_after_merge: true,
    }
  }
  const mr = () => ({
    iid: 3,
    title: 'Add export button',
    state: state.mrState,
    draft: false,
    author: other,
    source_branch: 'feature/export',
    target_branch: 'main',
    source_project_id: 100,
    target_project_id: 100,
    created_at: '2026-11-04T09:00:00Z',
    updated_at: '2026-11-05T09:30:00Z',
    web_url: `${base}/${PROJECT}/-/merge_requests/3`,
    user_notes_count: 1,
    description: 'Adds an **export** button. See [docs](/docs/export.md) and C:\\Windows\\win.ini',
    sha: state.headSha,
    diff_refs: { base_sha: BASE, head_sha: state.headSha, start_sha: BASE },
    detailed_merge_status: state.mrState === 'opened' ? 'mergeable' : 'not_open',
    merge_status: 'can_be_merged',
    has_conflicts: false,
    user: { can_merge: true },
    head_pipeline: { id: 55, status: 'success' },
    reviewers: [user],
    labels: ['feature'],
    ...(state.mrState === 'merged' ? { merged_by: user, merged_at: '2026-11-06T08:00:00Z' } : {}),
  })
  const diff = {
    old_path: 'src/app.ts',
    new_path: 'src/app.ts',
    new_file: false,
    deleted_file: false,
    renamed_file: false,
    diff: '@@ -1,3 +1,4 @@\n import x from "x"\n-const a = 1\n+const a = 2\n+export const b = 3\n console.log(a)\n',
  }
  const commit = { id: HEAD, title: 'Add export button', message: 'Add export button\n\nDetails', author_name: 'Colleague Dev', author_email: 'dev@example.com', authored_date: '2026-11-05T09:00:00Z', web_url: `${base}/${PROJECT}/-/commit/${HEAD}`, parent_ids: [BASE] }

  const server = createServer(async (req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1')
    const token = (req.headers['private-token'] as string | undefined) ?? null
    const body = req.method === 'GET' ? undefined : await readBody(req)
    requests.push({ method: req.method ?? 'GET', path: u.pathname, query: Object.fromEntries(u.searchParams), token, body })
    if (redirectTo) return send(res, 302, '', { Location: `${redirectTo}${u.pathname}` })
    if (!u.pathname.startsWith('/api/v4/')) return send(res, 404, { message: '404 Not Found' })
    if (token !== FAKE_GITLAB_TOKEN) return send(res, 401, { message: '401 Unauthorized' })
    const p = u.pathname.slice('/api/v4'.length)
    const m = (re: RegExp) => re.exec(p)
    const page = Number(u.searchParams.get('page') ?? 1)
    const per = Number(u.searchParams.get('per_page') ?? 20)
    if (p === '/user') return send(res, 200, user)
    if (p === '/personal_access_tokens/self') return send(res, 200, { scopes: ['api'], expires_at: '2027-01-01' })
    if (p === '/version') return send(res, 200, { version: '17.5.0' })
    if (p === '/projects') {
      const search = (u.searchParams.get('search') ?? '').toLowerCase()
      const all = Array.from({ length: count }, (_, i) => project(i)).filter((x) => !search || x.path_with_namespace.includes(search))
      const slice = all.slice((page - 1) * per, page * per)
      return send(res, 200, slice, page * per < all.length ? { 'x-next-page': String(page + 1) } : { 'x-next-page': '' })
    }
    const pm = m(/^\/projects\/(grp%2Fproj\d*)(\/.*)?$/)
    if (!pm) return send(res, 404, { message: '404 Project Not Found' })
    const projectPath = decodeURIComponent(pm[1]!)
    const rest = pm[2] ?? ''
    const idx = projectPath === PROJECT ? 0 : Number(projectPath.replace('grp/proj', ''))
    if (rest === '') return send(res, 200, project(idx))
    if (rest === '/merge_requests' && req.method === 'GET') {
      const st = u.searchParams.get('state')
      const list = [mr()].filter((x) => !st || x.state === st)
      return send(res, 200, list, { 'x-next-page': '' })
    }
    if (rest === '/merge_requests/3') return send(res, 200, mr())
    if (rest === '/merge_requests/3/approvals') return send(res, 200, { approved_by: [{ user }] })
    if (rest === '/merge_requests/3/discussions' && req.method === 'POST') {
      const b = body as { body?: unknown; position?: Record<string, unknown> }
      lineNotes.push({ project: projectPath, iid: 3, body: String(b?.body ?? ''), position: b?.position ?? {} })
      return send(res, 201, { id: 'd9', individual_note: false, notes: [{ id: 98, body: b?.body, author: user, created_at: '2026-11-06T10:01:00Z', system: false, position: b?.position }] })
    }
    if (rest === '/merge_requests/3/discussions')
      return send(res, 200, [
        { id: 'd1', individual_note: true, notes: [{ id: 11, body: 'Looks good', author: user, created_at: '2026-11-05T09:40:00Z', system: false }] },
        { id: 'd2', individual_note: false, notes: [{ id: 12, body: 'Rename this?', author: user, created_at: '2026-11-05T09:41:00Z', system: false, resolvable: true, resolved: false, position: { new_path: 'src/app.ts', new_line: 2 } }] },
        { id: 'd3', individual_note: true, notes: [{ id: 13, body: 'added 1 commit', author: other, created_at: '2026-11-05T09:20:00Z', system: true }] },
      ])
    if (rest === '/merge_requests/3/notes' && req.method === 'POST') {
      const text = String((body as { body?: unknown })?.body ?? '')
      notes.push({ project: projectPath, iid: 3, body: text })
      return send(res, 201, { id: 99, body: text, author: user, created_at: '2026-11-06T10:00:00Z', system: false })
    }
    if (rest === '/merge_requests/3/diffs') return send(res, 200, [diff], { 'x-next-page': '' })
    if (rest === '/merge_requests/3/merge' && req.method === 'PUT') {
      const sha = (body as { sha?: string })?.sha
      if (sha !== state.headSha) return send(res, 409, { message: 'SHA does not match HEAD of source branch' })
      merges.push({ project: projectPath, iid: 3, body })
      state.mrState = 'merged'
      return send(res, 200, { ...mr(), merge_commit_sha: 'c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0a1b2' })
    }
    if (rest === '/merge_requests/3/pipelines') return send(res, 200, [{ id: 55, status: 'success', ref: 'feature/export', sha: HEAD, source: 'merge_request_event', created_at: '2026-11-05T09:31:00Z', web_url: `${base}/${PROJECT}/-/pipelines/55` }], { 'x-next-page': '' })
    if (rest.startsWith('/repository/files/') && rest.endsWith('/raw')) {
      const f = decodeURIComponent(rest.split('/')[3]!)
      const ref = u.searchParams.get('ref')
      if (f in FILES) return send(res, 200, FILES[f]!)
      if (f !== 'src/app.ts') return send(res, 404, { message: '404 File Not Found' })
      return send(res, 200, ref === BASE ? 'import x from "x"\nconst a = 1\nconsole.log(a)\n' : 'import x from "x"\nconst a = 2\nexport const b = 3\nconsole.log(a)\n')
    }
    if (rest === '/repository/tree') {
      const dir = u.searchParams.get('path') ?? ''
      const list = TREE[dir]
      if (!list) return send(res, 404, { message: '404 Tree Not Found' })
      return send(res, 200, list.map((e, i) => ({ id: `t${i}`, name: e.name, type: e.type, path: dir ? `${dir}/${e.name}` : e.name, mode: e.mode ?? (e.type === 'tree' ? '040000' : '100644') })), { 'x-next-page': '' })
    }
    if (rest === '/repository/branches')
      return send(
        res,
        200,
        [
          { name: 'main', default: true, protected: true, merged: false, commit: { id: BASE, title: 'Initial', author_name: 'E2E User', committed_date: '2026-11-01T10:00:00Z' } },
          { name: 'feature/export', default: false, protected: false, merged: false, commit: { id: HEAD, title: 'Add export button', author_name: 'Colleague Dev', committed_date: '2026-11-05T09:00:00Z' } },
        ],
        { 'x-next-page': '' },
      )
    if (rest === '/repository/commits') return send(res, 200, [commit], { 'x-next-page': '' })
    if (rest === `/repository/commits/${HEAD}`) return send(res, 200, commit)
    if (rest === `/repository/commits/${HEAD}/diff`) return send(res, 200, [diff], { 'x-next-page': '' })
    if (rest === '/repository/compare') {
      const fwd = u.searchParams.get('from') === 'main'
      return send(res, 200, { commits: fwd ? [commit] : [], diffs: fwd ? [diff] : [] })
    }
    if (rest === '/events') return send(res, 200, [{ author: other, created_at: '2026-11-05T09:01:00Z', push_data: { action: 'pushed', ref: 'feature/export', commit_from: BASE, commit_to: HEAD, commit_count: 1, commit_title: 'Add export button' } }])
    if (rest === '/pipelines') return send(res, 200, [{ id: 55, status: 'success', ref: 'feature/export', sha: HEAD, source: 'push', created_at: '2026-11-05T09:31:00Z', web_url: `${base}/${PROJECT}/-/pipelines/55` }, { id: 54, status: 'failed', ref: 'main', sha: BASE, source: 'push', created_at: '2026-11-01T10:01:00Z', web_url: `${base}/${PROJECT}/-/pipelines/54` }], { 'x-next-page': '' })
    if (rest === '/pipelines/55/jobs') return send(res, 200, [{ id: 501, name: 'test', stage: 'test', status: 'success', duration: 42.4, allow_failure: false, web_url: `${base}/${PROJECT}/-/jobs/501` }], { 'x-next-page': '' })
    if (rest === '/pipelines/55/bridges') return send(res, 200, [])
    if (rest === '/jobs/501/trace') return send(res, 200, 'section_start:1:prepare\r\u001b[0K\u001b[32;1mRunning tests\u001b[0;m\nok 1 - all good\nsection_end:2:prepare\r\u001b[0K')
    return send(res, 404, { message: '404 Not Found' })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    url: base,
    sshHost,
    requests,
    merges,
    notes,
    lineNotes,
    state,
    get redirectTo() {
      return redirectTo
    },
    set redirectTo(v: string | null) {
      redirectTo = v
    },
    close: () => new Promise((r) => server.close(() => r())),
  }
}

export const FAKE_GITLAB = { project: PROJECT, head: HEAD, base: BASE }

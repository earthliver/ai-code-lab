import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { FakeRequest } from './fakeGitLab'

/**
 * Подделка GitHub Enterprise (REST `/api/v3`, GraphQL `/api/graphql`) для модульных тестов и e2e: 127.0.0.1, свой
 * токен (Bearer), запись запросов. Данные — по-английски.
 */

export const FAKE_GITHUB_TOKEN = 'ghp_e2eFakeToken0123456789abcdefABCD'

export interface FakeGitHub {
  url: string
  requests: FakeRequest[]
  merges: { repo: string; number: number; body: unknown }[]
  comments: { repo: string; number: number; body: string }[]
  /** комментарии ревью к строкам (POST /pulls/{n}/comments) */
  reviewComments: { repo: string; number: number; body: Record<string, unknown> }[]
  deletedRefs: string[]
  state: { prState: 'open' | 'closed'; merged: boolean; headSha: string; graphql: boolean }
  close(): Promise<void>
}

const REPO = 'owner/repo'
const HEAD = 'd4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0a1b2c3'
const BASE = 'e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0a1b2c3d4'

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Content-Type': typeof body === 'string' ? 'text/plain' : 'application/json', ...headers })
  res.end(typeof body === 'string' ? body : JSON.stringify(body))
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c as Buffer)
  const s = Buffer.concat(chunks).toString('utf8')
  try {
    return s ? JSON.parse(s) : undefined
  } catch {
    return s
  }
}

export async function startFakeGitHub(): Promise<FakeGitHub> {
  const requests: FakeRequest[] = []
  const merges: FakeGitHub['merges'] = []
  const comments: FakeGitHub['comments'] = []
  const deletedRefs: string[] = []
  const reviewComments: FakeGitHub['reviewComments'] = []
  const state: FakeGitHub['state'] = { prState: 'open', merged: false, headSha: HEAD, graphql: true }
  const me = { login: 'e2e', name: 'E2E User' }
  const dev = { login: 'colleague', name: 'Colleague Dev' }
  let base = ''
  const repo = () => ({
    full_name: REPO,
    name: 'repo',
    description: 'Demo repo',
    html_url: `${base}/${REPO}`,
    ssh_url: `git@${new URL(base).hostname}:${REPO}.git`,
    clone_url: `${base}/${REPO}.git`,
    default_branch: 'main',
    pushed_at: '2026-11-05T10:00:00Z',
    allow_merge_commit: true,
    allow_squash_merge: true,
    allow_rebase_merge: false,
    delete_branch_on_merge: false,
    permissions: { push: true },
  })
  const pull = () => ({
    number: 7,
    title: 'Fix login redirect',
    state: state.prState,
    draft: false,
    merged: state.merged,
    merged_at: state.merged ? '2026-11-06T08:00:00Z' : null,
    user: dev,
    head: { ref: 'fix/login', sha: state.headSha, repo: { full_name: REPO } },
    base: { ref: 'main', sha: BASE, repo: { full_name: REPO } },
    created_at: '2026-11-04T09:00:00Z',
    updated_at: '2026-11-05T09:30:00Z',
    html_url: `${base}/${REPO}/pull/7`,
    body: 'Fixes the **redirect** loop.',
    mergeable: true,
    mergeable_state: 'clean',
    requested_reviewers: [me],
    labels: [{ name: 'bug' }],
    comments: 1,
    review_comments: 1,
  })
  const file = { filename: 'src/login.ts', status: 'modified', additions: 1, deletions: 1, changes: 2, patch: '@@ -1,2 +1,2 @@\n-const loop = true\n+const loop = false\n export {}\n' }
  const commit = { sha: HEAD, html_url: `${base}/${REPO}/commit/${HEAD}`, commit: { message: 'Fix login redirect\n\nBody', author: { name: 'Colleague Dev', email: 'dev@example.com', date: '2026-11-05T09:00:00Z' } }, parents: [{ sha: BASE }], files: [file] }

  const server = createServer(async (req, res) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1')
    const auth = (req.headers.authorization as string | undefined) ?? null
    const body = req.method === 'GET' || req.method === 'DELETE' ? undefined : await readBody(req)
    requests.push({ method: req.method ?? 'GET', path: u.pathname, query: Object.fromEntries(u.searchParams), token: auth, body })
    if (auth !== `Bearer ${FAKE_GITHUB_TOKEN}`) return send(res, 401, { message: 'Bad credentials' })
    if (u.pathname === '/api/graphql' && req.method === 'POST') {
      if (!state.graphql) return send(res, 200, { errors: [{ message: 'disabled' }] })
      return send(res, 200, {
        data: {
          repository: {
            defaultBranchRef: { name: 'main' },
            refs: {
              totalCount: 2,
              nodes: [
                { name: 'fix/login', target: { oid: HEAD, messageHeadline: 'Fix login redirect', committedDate: '2026-11-05T09:00:00Z', author: { name: 'Colleague Dev' } } },
                { name: 'main', target: { oid: BASE, messageHeadline: 'Initial', committedDate: '2026-11-01T10:00:00Z', author: { name: 'E2E User' } } },
              ],
            },
          },
        },
      })
    }
    if (!u.pathname.startsWith('/api/v3/')) return send(res, 404, { message: 'Not Found' })
    const p = u.pathname.slice('/api/v3'.length)
    const r = `/repos/${REPO}`
    if (p === '/user') return send(res, 200, me, { 'x-oauth-scopes': 'repo, read:org', 'github-authentication-token-expiration': '2027-01-01 00:00:00 UTC' })
    if (p === '/user/repos') return send(res, 200, [repo()])
    if (p === '/search/issues') return send(res, 200, { total_count: 1, items: [{ number: 7, title: 'Fix login redirect', state: state.prState, user: dev, created_at: '2026-11-04T09:00:00Z', updated_at: '2026-11-05T09:30:00Z', html_url: `${base}/${REPO}/pull/7`, comments: 1, pull_request: { merged_at: state.merged ? '2026-11-06T08:00:00Z' : null } }] })
    if (!p.startsWith(r)) return send(res, 404, { message: 'Not Found' })
    const rest = p.slice(r.length)
    if (rest === '') return send(res, 200, repo())
    if (rest === '/pulls') return send(res, 200, u.searchParams.get('state') === 'open' && state.prState !== 'open' ? [] : [pull()])
    if (rest === '/pulls/7') return send(res, 200, pull())
    if (rest === '/pulls/7/reviews') return send(res, 200, [{ id: 1, user: me, state: 'APPROVED', body: '', submitted_at: '2026-11-05T09:45:00Z' }])
    if (rest.startsWith('/compare/')) return send(res, 200, { merge_base_commit: { sha: BASE }, ahead_by: 1, behind_by: 0, total_commits: 1, commits: [commit], files: [file] })
    if (rest === '/issues/7/comments' && req.method === 'GET') return send(res, 200, [{ id: 21, user: me, body: 'Looks good', created_at: '2026-11-05T09:40:00Z' }])
    if (rest === '/issues/7/comments' && req.method === 'POST') {
      const text = String((body as { body?: unknown })?.body ?? '')
      comments.push({ repo: REPO, number: 7, body: text })
      return send(res, 201, { id: 99, user: me, body: text, created_at: '2026-11-06T10:00:00Z' })
    }
    if (rest === '/pulls/7/comments' && req.method === 'POST') {
      const b = (body ?? {}) as Record<string, unknown>
      reviewComments.push({ repo: REPO, number: 7, body: b })
      return send(res, 201, { id: 32, user: me, body: b.body, created_at: '2026-11-06T10:01:00Z', path: b.path, line: b.line, side: b.side })
    }
    if (rest === '/pulls/7/comments') return send(res, 200, [{ id: 31, user: me, body: 'Typo here', created_at: '2026-11-05T09:41:00Z', path: 'src/login.ts', line: 1 }])
    if (rest === '/pulls/7/files') return send(res, 200, [file])
    if (rest === '/pulls/7/merge' && req.method === 'PUT') {
      if ((body as { sha?: string })?.sha !== state.headSha) return send(res, 409, { message: 'Head branch was modified. Review and try the merge again.' })
      merges.push({ repo: REPO, number: 7, body })
      state.prState = 'closed'
      state.merged = true
      return send(res, 200, { sha: 'f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5', merged: true })
    }
    if (rest.startsWith('/git/refs/heads/') && req.method === 'DELETE') {
      deletedRefs.push(decodeURIComponent(rest.slice('/git/refs/heads/'.length)))
      return send(res, 204, '')
    }
    if (rest === '/contents' || rest.startsWith('/contents/')) {
      const f = rest.slice('/contents/'.length).split('/').map(decodeURIComponent).join('/')
      const entry = (name: string, type: string, path: string, size = 0) => ({ name, path, type, size, sha: 'x', download_url: type === 'file' ? `${base}/raw/${path}` : null })
      if (f === '') return send(res, 200, [entry('README.md', 'file', 'README.md', 40), entry('src', 'dir', 'src'), { ...entry('lib', 'file', 'lib'), download_url: null }])
      if (f === 'src') return send(res, 200, [entry('login.ts', 'file', 'src/login.ts', 30)])
      // файл без Accept raw — описание объектом, как у GitHub
      if (f === 'README.md') return send(res, 200, String(req.headers.accept).includes('raw') ? '# Demo repo\n\nSee [login](src/login.ts).\n' : entry('README.md', 'file', 'README.md', 40))
      if (f !== 'src/login.ts') return send(res, 404, { message: 'Not Found' })
      return send(res, 200, u.searchParams.get('ref') === BASE ? 'const loop = true\nexport {}\n' : 'const loop = false\nexport {}\n')
    }
    if (rest === '/branches') return send(res, 200, [{ name: 'main', protected: true, commit: { sha: BASE } }, { name: 'fix/login', protected: false, commit: { sha: HEAD } }])
    if (rest === '/commits') return send(res, 200, [commit])
    if (rest === `/commits/${HEAD}`) return send(res, 200, commit)
    if (rest === '/activity') return send(res, 200, [{ activity_type: 'push', ref: 'refs/heads/fix/login', before: BASE, after: HEAD, timestamp: '2026-11-05T09:01:00Z', actor: dev }])
    if (rest === '/actions/runs') return send(res, 200, { total_count: 1, workflow_runs: [{ id: 900, status: 'completed', conclusion: 'failure', head_branch: 'fix/login', head_sha: HEAD, event: 'pull_request', name: 'CI', created_at: '2026-11-05T09:31:00Z', run_started_at: '2026-11-05T09:31:00Z', updated_at: '2026-11-05T09:33:30Z', html_url: `${base}/${REPO}/actions/runs/900` }] })
    if (rest === '/actions/runs/900/jobs') return send(res, 200, { jobs: [{ id: 901, name: 'build', status: 'completed', conclusion: 'failure', started_at: '2026-11-05T09:31:05Z', completed_at: '2026-11-05T09:33:20Z', html_url: `${base}/${REPO}/actions/runs/900/job/901` }] })
    return send(res, 404, { message: 'Not Found' })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { url: base, requests, merges, comments, reviewComments, deletedRefs, state, close: () => new Promise((r) => server.close(() => r())) }
}

export const FAKE_GITHUB = { repo: REPO, head: HEAD, base: BASE }

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { createForgeAdapter, forgeEndpoint, ForgeHttp, nextPage, tokenPageUrl, type ForgeError } from './index'
import { cleanLog } from './normalize'
import { FAKE_GITLAB, FAKE_GITLAB_TOKEN, startFakeGitLab } from './testing/fakeGitLab'
import { FAKE_GITHUB, FAKE_GITHUB_TOKEN, startFakeGitHub } from './testing/fakeGitHub'

const fetchNode = globalThis.fetch.bind(globalThis)
const code = (e: unknown) => (e as ForgeError).code

test('адрес сервера: https, без логина, хвосты API отрезаются; github.com → api.github.com; GHE → /api/v3', () => {
  assert.deepEqual(forgeEndpoint('gitlab', 'gitlab.example.com/'), { kind: 'gitlab', baseUrl: 'https://gitlab.example.com', apiUrl: 'https://gitlab.example.com/api/v4', webHost: 'gitlab.example.com' })
  assert.equal(forgeEndpoint('gitlab', 'https://gitlab.example.com/api/v4/projects').baseUrl, 'https://gitlab.example.com')
  assert.equal(forgeEndpoint('gitlab', 'https://h.example/gitlab/-/user_settings/personal_access_tokens').baseUrl, 'https://h.example/gitlab')
  assert.equal(forgeEndpoint('github', 'https://github.com/owner/repo').apiUrl, 'https://api.github.com')
  const ghe = forgeEndpoint('github', 'https://ghe.example.com/owner/repo')
  assert.equal(ghe.baseUrl, 'https://ghe.example.com')
  assert.equal(ghe.apiUrl, 'https://ghe.example.com/api/v3')
  assert.equal(ghe.graphqlUrl, 'https://ghe.example.com/api/graphql')
  assert.throws(() => forgeEndpoint('gitlab', 'http://gitlab.example.com'), (e) => code(e) === 'VALIDATION_FAILED')
  assert.throws(() => forgeEndpoint('gitlab', 'https://user:pass@gitlab.example.com'), (e) => code(e) === 'VALIDATION_FAILED')
  assert.throws(() => forgeEndpoint('gitlab', 'http://127.0.0.1:9'), (e) => code(e) === 'VALIDATION_FAILED')
  assert.equal(forgeEndpoint('gitlab', 'http://127.0.0.1:9', { allowLoopbackHttp: true }).apiUrl, 'http://127.0.0.1:9/api/v4')
  assert.match(tokenPageUrl(forgeEndpoint('gitlab', 'gitlab.example.com')), /personal_access_tokens\?.*scopes=api/)
})

test('ForgeHttp: путь только относительный и внутри API; страницы считаем сами', () => {
  const h = new ForgeHttp({ kind: 'gitlab', apiUrl: 'https://g.example/api/v4', token: 't', fetch: fetchNode })
  assert.equal(h.url('/projects', { search: 'a b', page: 2, x: undefined }), 'https://g.example/api/v4/projects?search=a+b&page=2')
  for (const bad of ['projects', '//evil.example/x', '/../x', '/a/../../x', 'https://evil.example/']) assert.throws(() => h.url(bad), (e) => code(e) === 'BAD_REQUEST', bad)
  assert.equal(nextPage(new Headers({ 'x-next-page': '3' }), 2), 3)
  assert.equal(nextPage(new Headers({ 'x-next-page': '' }), 2), undefined)
  assert.equal(nextPage(new Headers({ link: '<https://evil.example/?page=9>; rel="next"' }), 2), 3, 'адрес из Link не используется')
  assert.equal(nextPage(new Headers({}), 2), undefined)
})

test('GitLab: проверка токена, проекты, MR, обсуждения, файлы, слияние с sha, ветки, CI', async () => {
  const fake = await startFakeGitLab({ projects: 3 })
  try {
    const e = forgeEndpoint('gitlab', fake.url, { allowLoopbackHttp: true })
    const a = createForgeAdapter(e, FAKE_GITLAB_TOKEN, fetchNode)
    const c = await a.check()
    assert.deepEqual(c.user, { username: 'e2e', name: 'E2E User' })
    assert.deepEqual(c.scopes, ['api'])
    assert.equal(c.canWrite, true)
    assert.equal(c.version, '17.5.0')
    assert.ok(c.sshHosts.includes('gitlab.e2e.test') && c.sshHosts.includes('127.0.0.1'))
    assert.ok(fake.requests.every((r) => r.token === FAKE_GITLAB_TOKEN))

    const ps = await a.projects({})
    assert.equal(ps.items[0]!.fullPath, FAKE_GITLAB.project)
    assert.equal(ps.items[0]!.sshUrl, 'git@gitlab.e2e.test:grp/proj.git')
    assert.equal((await a.projects({ search: 'proj2' })).items.length, 1)
    const p = await a.project(FAKE_GITLAB.project)
    assert.equal(p.removeSourceDefault, true)
    assert.ok(fake.requests.some((r) => r.path === '/api/v4/projects/grp%2Fproj'), 'путь проекта закодирован целиком')

    const mrs = await a.mrs(FAKE_GITLAB.project, { state: 'opened', scope: 'all' })
    assert.equal(mrs.items[0]!.number, 3)
    await a.mrs(FAKE_GITLAB.project, { state: 'opened', scope: 'review' })
    assert.equal(fake.requests.at(-1)!.query.reviewer_id, '7')
    const mr = await a.mr(FAKE_GITLAB.project, 3)
    assert.equal(mr.mergeable, 'yes')
    assert.equal(mr.baseSha, FAKE_GITLAB.base)
    assert.equal(mr.pipeline, 'success')
    assert.deepEqual(mr.approvedBy.map((u) => u.username), ['e2e'])
    const notes = await a.notes(FAKE_GITLAB.project, 3)
    assert.equal(notes.length, 3)
    assert.equal(notes.find((n) => n.position)?.position?.path, 'src/app.ts')
    assert.equal(notes.find((n) => n.system)?.body, 'added 1 commit')
    const files = await a.files(FAKE_GITLAB.project, 3)
    assert.equal(files.files[0]!.status, 'modified')
    assert.match(files.files[0]!.patch!, /^@@ -1,3 \+1,4 @@/)
    assert.equal((await a.file(FAKE_GITLAB.project, FAKE_GITLAB.base, 'src/app.ts'))?.text.includes('const a = 1'), true)
    assert.ok(fake.requests.some((r) => r.path.endsWith('/repository/files/src%2Fapp%2Ets/raw')), 'точка в пути файла закодирована')
    assert.equal(await a.file(FAKE_GITLAB.project, FAKE_GITLAB.base, 'nope.ts'), null)

    await a.addNote(FAKE_GITLAB.project, 3, 'Thanks!')
    assert.deepEqual(fake.notes, [{ project: FAKE_GITLAB.project, iid: 3, body: 'Thanks!' }])
    // комментарий к строке: позиция по diff_refs; у контекстной строки — обе стороны
    const ln = await a.addLineNote(FAKE_GITLAB.project, { number: 3, body: 'Why 2?', path: 'src/app.ts', oldPath: 'src/app.ts', side: 'new', line: 2, headSha: mr.headSha, baseSha: mr.baseSha, startSha: mr.targetSha })
    assert.equal(ln.body, 'Why 2?')
    assert.equal(ln.thread, 'd9')
    assert.deepEqual(fake.lineNotes[0]!.position, { position_type: 'text', base_sha: FAKE_GITLAB.base, start_sha: mr.targetSha ?? FAKE_GITLAB.base, head_sha: mr.headSha, old_path: 'src/app.ts', new_path: 'src/app.ts', new_line: 2 })
    await a.addLineNote(FAKE_GITLAB.project, { number: 3, body: 'ctx', path: 'src/app.ts', oldPath: 'src/app.ts', side: 'new', line: 1, oldLine: 1, headSha: mr.headSha, baseSha: mr.baseSha })
    assert.equal(fake.lineNotes[1]!.position.old_line, 1)
    await a.addLineNote(FAKE_GITLAB.project, { number: 3, body: 'old', path: 'src/app.ts', oldPath: 'src/app.ts', side: 'old', line: 2, headSha: mr.headSha, baseSha: mr.baseSha })
    assert.equal(fake.lineNotes[2]!.position.old_line, 2)
    assert.equal(fake.lineNotes[2]!.position.new_line, undefined)
    await assert.rejects(a.merge(FAKE_GITLAB.project, { number: 3, sha: 'deadbeef', method: 'merge', removeSource: true }), (err) => code(err) === 'FORGE_CONFLICT')
    await a.merge(FAKE_GITLAB.project, { number: 3, sha: FAKE_GITLAB.head, method: 'squash', removeSource: true })
    assert.deepEqual(fake.merges[0]!.body, { sha: FAKE_GITLAB.head, squash: true, should_remove_source_branch: true })
    assert.equal((await a.mr(FAKE_GITLAB.project, 3)).blockers[0], 'not_open')

    const br = await a.branches(FAKE_GITLAB.project, {})
    assert.deepEqual(br.items.map((b) => b.name), ['main', 'feature/export'])
    const cmp = await a.compare(FAKE_GITLAB.project, 'main', 'feature/export')
    assert.equal(cmp.ahead, 1)
    assert.equal(cmp.behind, 0)
    assert.equal((await a.pushes(FAKE_GITLAB.project))[0]!.actor, 'Colleague Dev')
    const pl = await a.pipelines(FAKE_GITLAB.project, { ref: 'feature/export' })
    assert.equal(pl.items[0]!.status, 'success')
    const jobs = await a.jobs(FAKE_GITLAB.project, 55)
    assert.equal(jobs[0]!.durationSec, 42)
    const log = await a.jobLog(FAKE_GITLAB.project, 501)
    assert.equal(log!.text.includes('\u001b'), false)
    assert.equal(log!.text.includes('section_start'), false)
    assert.match(log!.text, /Running tests\nok 1 - all good/)
  } finally {
    await fake.close()
  }
})

test('GitLab: неверный токен — CREDENTIAL_INVALID; перенаправление — ошибка, токен на чужой хост не уходит', async () => {
  const fake = await startFakeGitLab()
  const evil = await startFakeGitLab()
  try {
    const e = forgeEndpoint('gitlab', fake.url, { allowLoopbackHttp: true })
    await assert.rejects(createForgeAdapter(e, 'glpat-wrongwrongwrongwrong', fetchNode).check(), (err) => code(err) === 'CREDENTIAL_INVALID')
    fake.redirectTo = evil.url
    await assert.rejects(createForgeAdapter(e, FAKE_GITLAB_TOKEN, fetchNode).check(), (err) => code(err) === 'FORGE_REDIRECT' || code(err) === 'FORGE_UNAVAILABLE')
    assert.equal(evil.requests.length, 0, 'чужой сервер запроса не получил')
  } finally {
    await fake.close()
    await evil.close()
  }
})

test('GitHub: проверка (права и срок из заголовков), PR, комментарии, слияние, ветки через GraphQL и запасной REST, CI', async () => {
  const fake = await startFakeGitHub()
  try {
    const e = forgeEndpoint('github', fake.url, { allowLoopbackHttp: true })
    assert.equal(e.apiUrl, `${fake.url}/api/v3`)
    const a = createForgeAdapter(e, FAKE_GITHUB_TOKEN, fetchNode)
    const c = await a.check()
    assert.deepEqual(c.scopes, ['repo', 'read:org'])
    assert.equal(c.expiresAt, '2027-01-01T00:00:00.000Z')
    assert.equal(c.canWrite, true)
    assert.ok(fake.requests.every((r) => r.token === `Bearer ${FAKE_GITHUB_TOKEN}`))

    assert.equal((await a.projects({})).items[0]!.fullPath, FAKE_GITHUB.repo)
    assert.deepEqual((await a.project(FAKE_GITHUB.repo)).mergeMethods, ['merge', 'squash'])
    const list = await a.mrs(FAKE_GITHUB.repo, { state: 'opened', scope: 'all' })
    assert.equal(list.items[0]!.source, 'fix/login')
    const mine = await a.mrs(FAKE_GITHUB.repo, { state: 'merged', scope: 'mine' })
    assert.match(fake.requests.at(-1)!.query.q!, /repo:owner\/repo is:pr is:merged author:@me/)
    assert.equal(mine.items.length, 1)
    const mr = await a.mr(FAKE_GITHUB.repo, 7)
    assert.equal(mr.mergeable, 'yes')
    assert.equal(mr.baseSha, FAKE_GITHUB.base)
    assert.deepEqual(mr.approvedBy.map((u) => u.username), ['e2e'])
    const notes = await a.notes(FAKE_GITHUB.repo, 7)
    assert.equal(notes.length, 2)
    assert.equal(notes.find((n) => n.position)?.position?.path, 'src/login.ts')
    assert.match((await a.files(FAKE_GITHUB.repo, 7)).files[0]!.patch!, /const loop = false/)
    assert.equal((await a.file(FAKE_GITHUB.repo, FAKE_GITHUB.base, 'src/login.ts'))!.text, 'const loop = true\nexport {}\n')
    await a.addNote(FAKE_GITHUB.repo, 7, 'LGTM')
    assert.equal(fake.comments[0]!.body, 'LGTM')
    // комментарий ревью к строке: коммит — head, удалённая строка — LEFT
    const rc = await a.addLineNote(FAKE_GITHUB.repo, { number: 7, body: 'Why?', path: 'src/login.ts', oldPath: 'src/login.ts', side: 'old', line: 1, headSha: mr.headSha, baseSha: mr.baseSha })
    assert.equal(rc.id, 'r32')
    assert.deepEqual(fake.reviewComments[0]!.body, { body: 'Why?', commit_id: mr.headSha, path: 'src/login.ts', line: 1, side: 'LEFT' })
    await a.merge(FAKE_GITHUB.repo, { number: 7, sha: FAKE_GITHUB.head, method: 'squash', removeSource: true })
    assert.deepEqual(fake.merges[0]!.body, { sha: FAKE_GITHUB.head, merge_method: 'squash' })
    assert.deepEqual(fake.deletedRefs, ['fix/login'])

    const br = await a.branches(FAKE_GITHUB.repo, {})
    assert.deepEqual(br.items.map((b) => [b.name, b.author]), [
      ['main', 'E2E User'],
      ['fix/login', 'Colleague Dev'],
    ])
    fake.state.graphql = false
    const rest = await a.branches(FAKE_GITHUB.repo, {})
    assert.equal(rest.items.find((b) => b.name === 'main')?.protected, true)
    assert.equal((await a.compare(FAKE_GITHUB.repo, 'main', 'fix/login')).ahead, 1)
    assert.equal((await a.pushes(FAKE_GITHUB.repo))[0]!.ref, 'fix/login')
    const runs = await a.pipelines(FAKE_GITHUB.repo, { ref: 'fix/login' })
    assert.equal(runs.items[0]!.status, 'failed')
    assert.equal(runs.items[0]!.durationSec, 150)
    const jobs = await a.jobs(FAKE_GITHUB.repo, 900)
    assert.equal(jobs[0]!.hasLog, false)
    assert.equal(await a.jobLog(FAKE_GITHUB.repo, 901), null)
  } finally {
    await fake.close()
  }
})

test('ForgeHttp: HTML вместо JSON, большой ответ и 429 с Retry-After', async () => {
  let hits = 0
  const srv = createServer((req, res) => {
    hits++
    if (req.url?.startsWith('/api/v4/html')) return void (res.writeHead(200, { 'Content-Type': 'text/html' }), res.end('<html>login</html>'))
    if (req.url?.startsWith('/api/v4/big')) return void (res.writeHead(200), res.end('x'.repeat(2000)))
    if (req.url?.startsWith('/api/v4/busy')) {
      if (hits % 2 === 1) return void (res.writeHead(429, { 'Retry-After': '1' }), res.end('{}'))
      return void (res.writeHead(200), res.end('{"ok":true}'))
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/api/v4`
  try {
    const h = new ForgeHttp({ kind: 'gitlab', apiUrl: url, token: 't', fetch: fetchNode })
    await assert.rejects(h.get('/html'), (e) => code(e) === 'FORGE_NOT_API')
    await assert.rejects(h.get('/big', undefined, { maxBytes: 1000 }), (e) => code(e) === 'FORGE_TOO_LARGE')
    hits = 0
    assert.deepEqual(await h.get('/busy'), { ok: true })
    await assert.rejects(h.get('/nope'), (e) => code(e) === 'FORGE_NOT_FOUND')
  } finally {
    await new Promise((r) => srv.close(r))
  }
})

test('журнал CI: без ANSI и меток разделов, перезапись строки \\r — последний вариант', () => {
  const r = cleanLog('section_start:1:x\r\u001b[0K\u001b[32mok\u001b[0m\nprogress 10%\rprogress 100%\nend')
  assert.equal(r.text, 'ok\nprogress 100%\nend')
})

test('файлы репозитория: дерево папки (папки первыми, подмодуль), файл, нет папки — null; «..» в пути — отказ до запроса', async () => {
  const gl = await startFakeGitLab()
  const gh = await startFakeGitHub()
  try {
    const a = createForgeAdapter(forgeEndpoint('gitlab', gl.url, { allowLoopbackHttp: true }), FAKE_GITLAB_TOKEN, fetchNode)
    const root = await a.tree(FAKE_GITLAB.project, FAKE_GITLAB.head, '')
    assert.deepEqual(
      root?.entries.map((e) => `${e.type}:${e.path}`),
      ['dir:docs', 'dir:src', 'submodule:vendor', 'file:logo.png', 'file:README.md'],
    )
    assert.deepEqual((await a.tree(FAKE_GITLAB.project, FAKE_GITLAB.head, 'docs'))?.entries.map((e) => e.path), ['docs/guide.md'])
    assert.equal(await a.tree(FAKE_GITLAB.project, FAKE_GITLAB.head, 'nope'), null)
    assert.match((await a.file(FAKE_GITLAB.project, FAKE_GITLAB.head, 'docs/guide.md'))!.text, /^# Guide/)
    const before = gl.requests.length
    for (const bad of ['../x', 'a/../../b', 'a//b', '/abs', 'a\b', '.']) {
      await assert.rejects(a.tree(FAKE_GITLAB.project, FAKE_GITLAB.head, bad), (e) => code(e) === 'BAD_REQUEST', bad)
      await assert.rejects(a.file(FAKE_GITLAB.project, FAKE_GITLAB.head, bad), (e) => code(e) === 'BAD_REQUEST', bad)
    }
    assert.equal(gl.requests.length, before, 'плохой путь не доходит до сервера')

    const h = createForgeAdapter(forgeEndpoint('github', gh.url, { allowLoopbackHttp: true }), FAKE_GITHUB_TOKEN, fetchNode)
    const ghRoot = await h.tree(FAKE_GITHUB.repo, FAKE_GITHUB.head, '')
    assert.deepEqual(ghRoot?.entries.map((e) => `${e.type}:${e.path}`), ['dir:src', 'submodule:lib', 'file:README.md'])
    assert.equal(ghRoot?.entries.find((e) => e.name === 'README.md')?.size, 40)
    assert.deepEqual((await h.tree(FAKE_GITHUB.repo, FAKE_GITHUB.head, 'src'))?.entries.map((e) => e.path), ['src/login.ts'])
    assert.equal(await h.tree(FAKE_GITHUB.repo, FAKE_GITHUB.head, 'README.md'), null, 'путь на файл — не папка')
    await assert.rejects(h.file(FAKE_GITHUB.repo, FAKE_GITHUB.head, 'src/../../../user'), (e) => code(e) === 'BAD_REQUEST')
    assert.ok(!gh.requests.some((r) => r.path.includes('..') || r.path === '/api/v3/user/../'), 'на сервер не ушёл путь с «..»')
  } finally {
    await gl.close()
    await gh.close()
  }
})

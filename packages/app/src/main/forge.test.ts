import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FAKE_GITLAB, FAKE_GITLAB_TOKEN, startFakeGitLab } from '@efpat/git/forge/testing'
import { ForgeStore } from './forgeStore'
import { ForgeService, type CommentConfirm, type MergeConfirm } from './forge'

// шифр-заглушка: обратимый, но не открытый текст (как DPAPI для теста)
const cipher = {
  available: () => true,
  encrypt: (p: string) => Buffer.from(p, 'utf8').reverse().toString('base64'),
  decrypt: (s: string) => Buffer.from(s, 'base64').reverse().toString('utf8'),
}

test('Git-серверы: проверка до сохранения, токен не в открытом виде, хост → подключение, слияние только после «да»', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'efpat-forge-'))
  const fake = await startFakeGitLab()
  try {
    const store = new ForgeStore(dir, cipher)
    const asked: Parameters<MergeConfirm>[0][] = []
    let answer = false
    const commentAsked: Parameters<CommentConfirm>[0][] = []
    let commentAnswer = false
    const svc = new ForgeService(store, globalThis.fetch.bind(globalThis), async (d) => (asked.push(d), answer), true, async (d) => (commentAsked.push(d), commentAnswer))

    // неверный токен — ничего не записано
    await assert.rejects(svc.save({ kind: 'gitlab', baseUrl: fake.url, token: 'glpat-wrongwrongwrongwrong' }), (e: Error & { code?: string }) => e.code === 'CREDENTIAL_INVALID')
    assert.equal(existsSync(join(dir, 'git-servers.json')), false)

    const info = await svc.save({ kind: 'gitlab', baseUrl: `${fake.url}/`, token: FAKE_GITLAB_TOKEN })
    assert.match(info.id, /^gitlab-[0-9a-f]{8}$/)
    assert.equal(info.user?.username, 'e2e')
    assert.equal(info.canWrite, true)
    assert.ok(info.hint.startsWith('glpat-') && !info.hint.includes('Fake'), info.hint)
    assert.equal('sealed' in info, false, 'окну — без зашифрованного токена')
    const disk = readFileSync(join(dir, 'git-servers.json'), 'utf8')
    assert.ok(!disk.includes(FAKE_GITLAB_TOKEN), 'токена в открытом виде на диске нет')

    // повторное подключение того же сервера — то же подключение, не копия
    const again = await svc.save({ kind: 'gitlab', baseUrl: fake.url, token: FAKE_GITLAB_TOKEN })
    assert.equal(again.id, info.id)
    assert.equal(svc.list().length, 1)
    // замена токена на плохой — прежний остаётся рабочим
    await assert.rejects(svc.save({ id: info.id, kind: 'gitlab', baseUrl: fake.url, token: 'glpat-badbadbadbadbadbad' }))
    assert.equal((await svc.test(info.id)).lastCheckOk, true)

    // хост удалённого (ssh-хост из ответа сервера) → подключение
    assert.deepEqual(svc.classify('gitlab.e2e.test'), { kind: 'gitlab', connectionId: info.id })
    assert.deepEqual(svc.classify('127.0.0.1'), { kind: 'gitlab', connectionId: info.id })
    assert.equal(svc.classify('github.com'), undefined)

    // кэш: второй список проектов — без запроса; refresh — мимо кэша
    const n0 = fake.requests.length
    await svc.projects(info.id)
    await svc.projects(info.id)
    assert.equal(fake.requests.length, n0 + 1)

    // комментарий к строке: устаревший sha — отказ до вопроса; «нет» — сервер не тронут; «да» — обсуждение с позицией
    const lineReq = { path: 'src/app.ts', oldPath: 'src/app.ts', side: 'new' as const, line: 2, body: 'Why 2?' }
    await assert.rejects(svc.addLineNote(info.id, FAKE_GITLAB.project, 3, { ...lineReq, sha: 'deadbeef00' }), (e: Error & { code?: string }) => e.code === 'FORGE_CONFLICT')
    assert.equal(commentAsked.length, 0)
    assert.deepEqual(await svc.addLineNote(info.id, FAKE_GITLAB.project, 3, { ...lineReq, sha: FAKE_GITLAB.head }), { posted: false })
    assert.equal(commentAsked[0]!.path, 'src/app.ts')
    assert.equal(commentAsked[0]!.line, 2)
    assert.equal(fake.lineNotes.length, 0)
    commentAnswer = true
    const posted = await svc.addLineNote(info.id, FAKE_GITLAB.project, 3, { ...lineReq, sha: FAKE_GITLAB.head })
    assert.equal(posted.posted, true)
    assert.equal(fake.lineNotes[0]!.position.head_sha, FAKE_GITLAB.head)

    // слияние: устаревший sha — отказ до вопроса; «нет» — сервер не тронут; «да» — слито с sha
    await assert.rejects(svc.merge(info.id, FAKE_GITLAB.project, 3, 'deadbeef00', 'merge', true), (e: Error & { code?: string }) => e.code === 'FORGE_CONFLICT')
    assert.equal(asked.length, 0)
    assert.deepEqual(await svc.merge(info.id, FAKE_GITLAB.project, 3, FAKE_GITLAB.head, 'merge', true), { merged: false })
    assert.equal(asked.length, 1)
    assert.equal(asked[0]!.mr.number, 3)
    assert.equal(asked[0]!.kind, 'gitlab')
    assert.equal(fake.merges.length, 0)
    answer = true
    const done = await svc.merge(info.id, FAKE_GITLAB.project, 3, FAKE_GITLAB.head, 'merge', true)
    assert.equal(done.merged, true)
    assert.equal(fake.merges.length, 1)
    // после слияния кэш проекта сброшен — запрос уже «слит»
    assert.equal((await svc.mr(info.id, FAKE_GITLAB.project, 3)).state, 'merged')
    await assert.rejects(svc.merge(info.id, FAKE_GITLAB.project, 3, FAKE_GITLAB.head, 'merge', true), (e: Error & { code?: string }) => e.code === 'FORGE_CONFLICT')

    // неверный путь проекта — отказ без запроса
    assert.throws(() => svc.mrs(info.id, '../x', { state: 'opened', scope: 'all' }))
    // http не на 127.0.0.1 / без флага e2e — отказ
    const strict = new ForgeService(new ForgeStore(mkdtempSync(join(tmpdir(), 'efpat-forge2-')), cipher), globalThis.fetch.bind(globalThis), async () => true, false)
    await assert.rejects(strict.save({ kind: 'gitlab', baseUrl: fake.url, token: FAKE_GITLAB_TOKEN }), (e: Error & { code?: string }) => e.code === 'VALIDATION_FAILED')

    svc.remove(info.id)
    assert.equal(svc.list().length, 0)
    assert.equal(svc.classify('gitlab.e2e.test'), undefined)
  } finally {
    await fake.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

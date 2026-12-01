import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { classifyRemoteError, cloneArgs, cloneRepo, cloneUrlProblem, gitVersionOk, lsRemote, repoNameFromUrl, sanitizeRepoName } from './clone'
import { runGit } from './run'

test('адрес клона: ssh, scp, https — да; опция, ext::, пароль в адресе, http, папка — нет', () => {
  for (const ok of ['git@gitlab.example.com:team/sales-report.git', 'ssh://git@gitlab.example.com:2222/a/b.git', 'https://github.com/owner/repo.git', 'work:grp/proj.git']) assert.equal(cloneUrlProblem(ok), null, ok)
  for (const bad of ['', '--upload-pack=calc', 'ext::sh -c calc', 'fd::3', 'https://u:token@github.com/o/r.git', 'http://gitlab.example.com/a/b.git', 'C:\\repos\\x', 'file:///C:/x', '\\\\srv\\share\\x', 'git@host:a b.git', 'c:repo'])
    assert.notEqual(cloneUrlProblem(bad), null, bad)
  assert.equal(cloneUrlProblem('file:///C:/x', { allowFile: true }), null)
  assert.deepEqual(cloneArgs('u', 'd').slice(-3), ['--', 'u', 'd'])
  assert.ok(cloneArgs('u', 'd').includes('--no-recurse-submodules'))
})

test('имя папки клона: из адреса, без запрещённых символов и зарезервированных имён', () => {
  assert.equal(repoNameFromUrl('git@gitlab.example.com:team/sales-report.git'), 'sales-report')
  assert.equal(repoNameFromUrl('https://github.com/owner/repo/'), 'repo')
  assert.equal(sanitizeRepoName('a<b>:c|d?. '), 'a-b--c-d-')
  assert.equal(sanitizeRepoName('CON'), 'CON_')
  assert.equal(sanitizeRepoName('nul.txt'), 'nul.txt_')
  assert.equal(sanitizeRepoName('...'), 'repo')
})

test('вид сетевой ошибки git и версия git', () => {
  assert.equal(classifyRemoteError('Host key verification failed.\nfatal: Could not read from remote repository.'), 'HOST_KEY')
  assert.equal(classifyRemoteError('git@gitlab.example.com: Permission denied (publickey).'), 'PUBLICKEY')
  assert.equal(classifyRemoteError("ssh: Could not resolve hostname gitlab.x: No such host is known."), 'DNS')
  assert.equal(classifyRemoteError('fatal: unable to access: SSL certificate problem: unable to get local issuer certificate'), 'TLS')
  assert.equal(classifyRemoteError('', 'TIMEOUT'), 'TIMEOUT')
  assert.equal(gitVersionOk('git version 2.45.1.windows.1'), true)
  assert.equal(gitVersionOk('git version 2.44.0.windows.1'), false)
  assert.equal(gitVersionOk('git version 2.53.0.windows.2'), true)
})

test('клонирование из локального bare: предпроверка, прогресс, рабочая копия', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'efpat-clone-'))
  try {
    const src = join(dir, 'src')
    mkdirSync(src)
    await runGit(['init', '-q', '-b', 'main'], { cwd: src })
    for (const [k, v] of [['user.name', 'T'], ['user.email', 't@e.x'], ['commit.gpgsign', 'false'], ['core.hooksPath', '.no-hooks']]) await runGit(['config', k!, v!], { cwd: src })
    writeFileSync(join(src, 'a.txt'), 'hello\n')
    await runGit(['add', '.'], { cwd: src })
    await runGit(['commit', '-q', '-m', 'init'], { cwd: src })
    const bare = join(dir, 'remote.git')
    await runGit(['clone', '-q', '--bare', src, bare], { cwd: dir })
    const url = `file:///${bare.replace(/\\/g, '/')}`
    await lsRemote(url, dir)
    const target = join(dir, 'parent')
    mkdirSync(target)
    const lines: string[] = []
    await cloneRepo(url, target, 'copy', { onProgress: (l) => lines.push(l) })
    assert.ok(existsSync(join(target, 'copy', 'a.txt')))
    assert.ok(lines.length > 0, 'прогресс пришёл')
    await assert.rejects(lsRemote(`file:///${join(dir, 'none.git').replace(/\\/g, '/')}`, dir))
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })
  }
})

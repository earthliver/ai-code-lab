import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { guessForgeKind, parseRemoteUrl, pickPrimaryRemote, readRemotes, remotesFromConfig, sshAliasesFromConfig } from './remote'

test('адрес удалённого: scp, ssh://, https, git:// — хост, путь, адрес без токена', () => {
  assert.deepEqual(parseRemoteUrl('git@gitlab.example.com:team/sales-report.git'), {
    protocol: 'ssh',
    host: 'gitlab.example.com',
    path: 'team/sales-report',
    url: 'git@gitlab.example.com:team/sales-report.git',
  })
  assert.deepEqual(parseRemoteUrl('ssh://git@GitLab.Example.com:2222/grp/sub/proj.git'), {
    protocol: 'ssh',
    host: 'gitlab.example.com',
    port: 2222,
    path: 'grp/sub/proj',
    url: 'ssh://git@gitlab.example.com:2222/grp/sub/proj.git',
  })
  const https = parseRemoteUrl('https://oauth2:glpat-abcdefghijklmnopqrst@gitlab.example.com/grp/proj.git')!
  assert.equal(https.protocol, 'https')
  assert.equal(https.host, 'gitlab.example.com')
  assert.equal(https.path, 'grp/proj')
  assert.ok(!https.url.includes('glpat') && !https.url.includes('oauth2'), 'токен в адресе не показываем')
  assert.equal(parseRemoteUrl('https://github.com/owner/repo')!.path, 'owner/repo')
  assert.equal(parseRemoteUrl('git+ssh://git@github.com/owner/repo.git')!.protocol, 'ssh')
  assert.equal(parseRemoteUrl('git://example.org/x/y.git')!.protocol, 'git')
})

test('локальные удалённые — не «внешний»: диск, UNC, file://, относительный путь', () => {
  for (const u of ['C:\\repos\\x.git', 'C:/repos/x.git', '\\\\server\\share\\x.git', 'file:///C:/repos/x.git', '../x.git', './x', '/srv/git/x.git', 'c:repo', '', 'ftp://h/x']) {
    assert.equal(parseRemoteUrl(u), null, u)
  }
})

test('алиас из ~/.ssh/config подменяет хост', () => {
  const aliases = sshAliasesFromConfig(['Host work gl', '  HostName gitlab.example.com', '  User git', 'Host *', '  ServerAliveInterval 30', 'Host gh', 'HostName=github.com'].join('\n'))
  assert.equal(aliases.get('work'), 'gitlab.example.com')
  assert.equal(aliases.get('gl'), 'gitlab.example.com')
  assert.equal(aliases.get('gh'), 'github.com')
  assert.equal(aliases.has('*'), false)
  assert.equal(parseRemoteUrl('work:grp/proj.git', aliases)!.host, 'gitlab.example.com')
})

test('удалённые из .git/config и выбор основного: origin, если на сервере, иначе первый сетевой', () => {
  const cfg = ['[core]', '\tbare = false', '[remote "origin"]', '\turl = C:/backup/x.git', '\tfetch = +refs/heads/*:refs/remotes/origin/*', '[remote "Upstream"]', '\turl = "git@github.com:Owner/Repo.git" ; комментарий', '[branch "main"]', '\tremote = origin'].join('\n')
  const remotes = remotesFromConfig(cfg)
  assert.deepEqual(remotes, [
    { name: 'origin', url: 'C:/backup/x.git' },
    { name: 'Upstream', url: 'git@github.com:Owner/Repo.git' },
  ])
  const p = pickPrimaryRemote(remotes)!
  assert.equal(p.name, 'Upstream')
  assert.equal(p.parsed.host, 'github.com')
  assert.equal(p.others, 1)
  assert.equal(pickPrimaryRemote([{ name: 'origin', url: 'C:/backup/x.git' }]), null)
})

test('readRemotes: .git папкой и файлом worktree', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'efpat-remote-'))
  try {
    const repo = join(dir, 'repo')
    mkdirSync(join(repo, '.git'), { recursive: true })
    writeFileSync(join(repo, '.git', 'config'), '[remote "origin"]\n\turl = git@gitlab.example.com:a/b.git\n')
    assert.deepEqual(await readRemotes(repo), [{ name: 'origin', url: 'git@gitlab.example.com:a/b.git' }])
    const wt = join(dir, 'wt')
    mkdirSync(wt)
    writeFileSync(join(wt, '.git'), `gitdir: ${join(repo, '.git')}\n`)
    assert.equal((await readRemotes(wt))[0]?.name, 'origin')
    assert.deepEqual(await readRemotes(join(dir, 'нет')), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('вид сервера по хосту', () => {
  assert.equal(guessForgeKind('github.com'), 'github')
  assert.equal(guessForgeKind('gitlab.example.com'), 'gitlab')
  assert.equal(guessForgeKind('gitlab.com'), 'gitlab')
  assert.equal(guessForgeKind('git.example.org'), undefined)
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { GitRepoInfo, GitStatus } from '@efpat/shared/git'
import { DEFAULT_REPO_FILTER, filterRepos, isFiltered, lastChangeOf, matchesQuery, sourcesOf, type RepoFilter } from './repoFilter'

const NOW = Date.parse('2026-11-19T12:00:00Z')
const H = 3_600_000

function repo(name: string, o: { host?: string; kind?: 'gitlab' | 'github'; branch?: string; commit?: number; edit?: number; dirty?: number; unsafe?: boolean } = {}): GitRepoInfo {
  const change = { path: 'a.txt', abs: `C:\\work\\${name}\\a.txt`, kind: 'modified' as const, letter: 'M' }
  const status: GitStatus = {
    root: `C:\\work\\${name}`,
    head: o.branch ?? 'main',
    oid: 'abc',
    ahead: 0,
    behind: 0,
    stash: 0,
    state: null,
    merge: [],
    staged: [],
    changes: Array.from({ length: o.dirty ?? 0 }, () => change),
    untracked: [],
    updatedAt: NOW,
    ...(o.commit ? { lastCommitAt: o.commit } : {}),
    ...(o.edit ? { lastEditAt: o.edit } : {}),
  }
  return {
    root: `C:\\work\\${name}`,
    name,
    status: o.unsafe ? null : status,
    ...(o.unsafe ? { unsafe: true } : {}),
    ...(o.host ? { remote: { name: 'origin', url: `git@${o.host}:team/${name}.git`, host: o.host, path: `team/${name}`, protocol: 'ssh' as const, others: 0, ...(o.kind ? { kind: o.kind } : {}) } } : {}),
  }
}

const REPOS = [
  repo('pulse', { host: 'gitlab.example.com', kind: 'gitlab', commit: NOW - 30 * 24 * H }),
  repo('Dante', { commit: NOW - 2 * H, branch: 'feature/dql' }),
  repo('lab-notes', { host: 'gitlab.example.com', kind: 'gitlab', commit: NOW - 50 * H, edit: NOW - 1 * H, dirty: 3 }),
  repo('throughline', { commit: NOW - 10 * 24 * H }),
  repo('vscode-statusbar', { host: 'github.com', kind: 'github', commit: NOW - 5 * H }),
  repo('app10', { commit: NOW - 400 * 24 * H }),
  repo('app9'),
]
const names = (list: GitRepoInfo[]) => list.map((r) => r.name)
const f = (patch: Partial<RepoFilter>): RepoFilter => ({ ...DEFAULT_REPO_FILTER, ...patch })

test('repo filter: quick search — name, path, branch and server; several words must all match, any case', () => {
  const r = REPOS[2]!
  assert.ok(matchesQuery(r, 'NOTES'))
  assert.ok(matchesQuery(r, 'work\\lab'), 'путь с обратными слэшами')
  assert.ok(matchesQuery(r, 'gitlab.example.com/team'), 'адрес на сервере')
  assert.ok(matchesQuery(REPOS[1]!, 'dql'), 'ветка')
  assert.ok(matchesQuery(r, 'notes  lab'))
  assert.ok(!matchesQuery(r, 'lab pulse'))
  assert.deepEqual(names(filterRepos(REPOS, f({ query: 'app' }))), ['app9', 'app10'], 'числа в именах — по значению')
})

test('repo filter: orders — changed first (as before), by last change, by name, by source in groups', () => {
  assert.deepEqual(names(filterRepos(REPOS, f({}))), ['lab-notes', 'app9', 'app10', 'Dante', 'pulse', 'throughline', 'vscode-statusbar'])
  // последний коммит или незакоммиченная правка — что позже; без даты — в конце
  assert.equal(lastChangeOf(REPOS[2]!), NOW - 1 * H)
  assert.deepEqual(names(filterRepos(REPOS, f({ sort: 'recent' }))), ['lab-notes', 'Dante', 'vscode-statusbar', 'throughline', 'pulse', 'app10', 'app9'])
  assert.deepEqual(names(filterRepos(REPOS, f({ sort: 'name' }))), ['app9', 'app10', 'Dante', 'lab-notes', 'pulse', 'throughline', 'vscode-statusbar'])
  // локальные первыми, затем серверы по числу репозиториев
  assert.deepEqual(names(filterRepos(REPOS, f({ sort: 'source' }))), ['app9', 'app10', 'Dante', 'throughline', 'lab-notes', 'pulse', 'vscode-statusbar'])
  assert.deepEqual(sourcesOf(REPOS), [
    { id: 'local', count: 4 },
    { id: 'gitlab.example.com', count: 2, kind: 'gitlab' },
    { id: 'github.com', count: 1, kind: 'github' },
  ])
})

test('repo filter: source and how recent; repositories without a date or status do not pass a period', () => {
  assert.deepEqual(names(filterRepos(REPOS, f({ source: 'local', sort: 'name' }))), ['app9', 'app10', 'Dante', 'throughline'])
  assert.deepEqual(names(filterRepos(REPOS, f({ source: 'github.com' }))), ['vscode-statusbar'])
  assert.deepEqual(names(filterRepos(REPOS, f({ period: 'day', sort: 'recent' }), NOW)), ['lab-notes', 'Dante', 'vscode-statusbar'])
  assert.deepEqual(names(filterRepos(REPOS, f({ period: 'week', sort: 'recent' }), NOW)), ['lab-notes', 'Dante', 'vscode-statusbar'])
  assert.deepEqual(names(filterRepos(REPOS, f({ period: 'month', sort: 'recent' }), NOW)), ['lab-notes', 'Dante', 'vscode-statusbar', 'throughline', 'pulse'])
  assert.deepEqual(names(filterRepos(REPOS, f({ period: 'dirty' }))), ['lab-notes'])
  const unsafe = repo('suspicious', { unsafe: true, host: 'gitlab.example.com' })
  assert.deepEqual(names(filterRepos([unsafe], f({ query: 'susp' }))), ['suspicious'], 'поиск и источник — и для недоверенных')
  assert.deepEqual(names(filterRepos([unsafe], f({ period: 'month' }))), [])
  assert.equal(isFiltered(f({ sort: 'name' })), false, 'порядок — не фильтр')
  assert.equal(isFiltered(f({ query: '  ' })), false)
  assert.equal(isFiltered(f({ source: 'local' })), true)
})

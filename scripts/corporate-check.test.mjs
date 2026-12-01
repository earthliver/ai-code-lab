import { test } from 'node:test'
import assert from 'node:assert/strict'
import { denylistHits, hashTerm, normalizeTerm, parseDenylist, patternExempt, patternHits } from './corporate-check.mjs'
import { exportFiles, matchesAny } from './export-tree.mjs'

const salt = 'abc123'
const list = parseDenylist([`salt:${salt}`, hashTerm(salt, 'corp example'), hashTerm(salt, 'secret system')].join('\n'))

test('термины нормализуются и находятся внутри адресов и идентификаторов', () => {
  assert.equal(normalizeTerm('Corp.Example'), 'corp example')
  assert.equal(normalizeTerm('Secret_System'), 'secret system')
  assert.equal(normalizeTerm('a b c d'), '')
  assert.ok(denylistHits('url = https://gitlab.corp.example/x', list).length > 0)
  assert.ok(denylistHits('SELECT * FROM secret_system.users', list).length > 0)
  assert.deepEqual(denylistHits('совершенно обычный код', list), [])
  assert.deepEqual(denylistHits('corp only', list), [])
})

test('шаблоны: GUID, поля JIRA, частные IP, почта не на example', () => {
  // строки ниже — синтетика, на которой проверяются сами шаблоны
  assert.deepEqual(patternHits("clientId: '0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b'"), ['GUID']) // corporate-check: allow
  assert.deepEqual(patternHits('fields.customfield_10234'), ['поле JIRA']) // corporate-check: allow
  assert.deepEqual(patternHits('host 192.168.1.20'), ['частный IP']) // corporate-check: allow
  assert.deepEqual(patternHits('mail to someone@company.test'), ['почта не на example-домене']) // corporate-check: allow
  assert.deepEqual(patternHits('clone git@github.com:o/r.git, https://u:token@github.com/o/r.git'), [])
  assert.deepEqual(patternHits('mail to e2e@example.invalid'), [])
  assert.deepEqual(patternHits('commercial license: earthliver@gmail.com'), [])
  assert.deepEqual(patternHits('version 10.4 и 1.2.3.4'), [])
})

test('бандл: короткое одно слово не считается, двухсловный термин — считается; тесты без шаблонов', () => {
  const short = parseDenylist([`salt:${salt}`, hashTerm(salt, 'abc'), hashTerm(salt, 'abc def')].join('\n'))
  assert.equal(denylistHits('const ABC = 1', short, 5).length, 0)
  assert.equal(denylistHits('const ABC = 1', short).length, 1)
  assert.equal(denylistHits('host abc.def', short, 5).length, 1)
  assert.ok(patternExempt('packages/x/src/a.test.ts') && patternExempt('e2e/app.e2e.ts') && patternExempt('packages/engine/fixtures/t.jsonl'))
  assert.ok(!patternExempt('packages/x/src/a.ts'))
})

test('словарь: без соли не читается', () => {
  assert.throws(() => parseDenylist('deadbeef'))
})

test('публичное дерево: исключённое не идёт, наложение public/ встаёт в корень и подменяет файл', () => {
  assert.ok(matchesAny('docs/research/x.md', ['docs/research/']))
  assert.ok(!matchesAny('docs/researcher.md', ['docs/research/']))
  assert.ok(matchesAny('README.md', ['README.md']))
  const cfg = { overlay: 'public', exclude: ['README.md', 'CLAUDE.md', 'scripts/spikes/'], removed: [] }
  const files = exportFiles(undefined, ['README.md', 'CLAUDE.md', 'src/a.ts', 'scripts/spikes/p.ts', 'public/README.md', 'public/LICENSE'], cfg)
  assert.deepEqual(files, [
    { path: 'LICENSE', source: 'public/LICENSE' },
    { path: 'README.md', source: 'public/README.md' },
    { path: 'src/a.ts', source: 'src/a.ts' },
  ])
})

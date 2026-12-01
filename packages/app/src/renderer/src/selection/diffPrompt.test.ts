import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setLang } from '@efpat/shared/i18n'
import { buildDiffPrompt, DIFF_INLINE_MAX, DIFF_PRESET_TEXTS, diffPresets, gitDiffCommand, unifiedHunks } from './diffPrompt'

const OLD = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o'].join('\n')

test('hunks: a changed line with 3 lines of context', () => {
  const neu = OLD.replace('h', 'H')
  const [h, ...rest] = unifiedHunks(OLD, neu, [{ originalStartLineNumber: 8, originalEndLineNumber: 8, modifiedStartLineNumber: 8, modifiedEndLineNumber: 8 }])
  assert.equal(rest.length, 0)
  assert.equal(h, ['@@ -5,7 +5,7 @@', ' e', ' f', ' g', '-h', '+H', ' i', ' j', ' k'].join('\n'))
})

test('hunks: insertion and deletion (end = 0), at the file edges', () => {
  // после строки 2 вставлены две строки
  const ins = unifiedHunks('a\nb\nc', 'a\nb\nX\nY\nc', [{ originalStartLineNumber: 2, originalEndLineNumber: 0, modifiedStartLineNumber: 3, modifiedEndLineNumber: 4 }])
  assert.deepEqual(ins, [['@@ -1,3 +1,5 @@', ' a', ' b', '+X', '+Y', ' c'].join('\n')])
  // первая строка удалена
  const del = unifiedHunks('a\nb\nc', 'b\nc', [{ originalStartLineNumber: 1, originalEndLineNumber: 1, modifiedStartLineNumber: 0, modifiedEndLineNumber: 0 }])
  assert.deepEqual(del, [['@@ -1,3 +1,2 @@', '-a', ' b', ' c'].join('\n')])
})

test('hunks: close changes merge, distant ones stay apart', () => {
  const near = unifiedHunks(OLD, OLD.replace('c', 'C').replace('i', 'I'), [
    { originalStartLineNumber: 3, originalEndLineNumber: 3, modifiedStartLineNumber: 3, modifiedEndLineNumber: 3 },
    { originalStartLineNumber: 9, originalEndLineNumber: 9, modifiedStartLineNumber: 9, modifiedEndLineNumber: 9 },
  ])
  assert.equal(near.length, 1)
  const far = unifiedHunks(OLD, OLD.replace('a', 'A').replace('o', 'O'), [
    { originalStartLineNumber: 1, originalEndLineNumber: 1, modifiedStartLineNumber: 1, modifiedEndLineNumber: 1 },
    { originalStartLineNumber: 15, originalEndLineNumber: 15, modifiedStartLineNumber: 15, modifiedEndLineNumber: 15 },
  ])
  assert.equal(far.length, 2)
  assert.match(far[1]!, /^@@ -12,4 \+12,4 @@/)
})

test('git diff command for each pair of versions', () => {
  assert.equal(gitDiffCommand('INDEX', 'WORKTREE', 'docs/a.md'), 'git diff -- docs/a.md')
  assert.equal(gitDiffCommand('HEAD', 'INDEX', 'docs/a.md'), 'git diff --cached -- docs/a.md')
  assert.equal(gitDiffCommand('abc^', 'abc', 'docs/a.md'), 'git diff abc^ abc -- docs/a.md')
  assert.equal(gitDiffCommand('HEAD', 'WORKTREE', 'docs/a.md'), 'git diff HEAD -- docs/a.md')
})

test('diff prompt: title, versions, fenced diff; a long diff is cut with a hint for the agent', () => {
  const hunk = ['@@ -1,1 +1,1 @@', '-old', '+new'].join('\n')
  const short = buildDiffPrompt({ path: 'C:\\p\\spec.md', leftLabel: 'HEAD', rightLabel: 'Рабочая копия', hunks: [hunk] }, { title: 'Что изменилось', text: 'Опиши.' }, { fileAccess: false, cwd: 'C:\\p' })
  assert.match(short, /^Что изменилось: spec\.md \(HEAD → Рабочая копия\)\nОпиши\.\n/)
  assert.match(short, /`spec\.md`: слева — HEAD, справа — Рабочая копия/)
  assert.match(short, /~~~diff\n@@ -1,1 \+1,1 @@\n-old\n\+new\n~~~/)
  const big = 'x'.repeat(DIFF_INLINE_MAX - 10)
  const long = buildDiffPrompt(
    { path: 'C:\\p\\docs\\spec.md', leftLabel: 'HEAD', rightLabel: 'WT', hunks: [big, hunk, hunk], git: { root: 'C:\\p', left: 'HEAD', right: 'WORKTREE' } },
    { title: 'T', text: 'x' },
    { fileAccess: true },
  )
  assert.match(long, /Показаны первые 1 из 3 кусков/)
  assert.match(long, /git diff HEAD -- docs\/spec\.md/)
})

test('diff presets: both languages, English without Cyrillic', () => {
  for (const p of diffPresets()) {
    assert.ok(DIFF_PRESET_TEXTS.ru[p.id] && DIFF_PRESET_TEXTS.en[p.id], p.id)
    assert.ok(!/[А-Яа-яЁё]/.test(DIFF_PRESET_TEXTS.en[p.id]!), p.id)
  }
  setLang('en')
  try {
    assert.equal(diffPresets()[0]!.text, DIFF_PRESET_TEXTS.en.changes)
  } finally {
    setLang('ru')
  }
})

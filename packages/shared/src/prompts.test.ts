import { test } from 'node:test'
import assert from 'node:assert/strict'
import { globToRegExp, matchesFiles, ProjectPromptsSchema, PromptPresetSchema } from './prompts'

test('prompts: masks — name anywhere, path with a slash, ** for any folders, case-insensitive', () => {
  assert.ok(matchesFiles(undefined, 'docs/a.md'))
  assert.ok(matchesFiles('', 'docs/a.md'))
  assert.ok(matchesFiles('*.md', 'docs\\specs\\Payments.MD'))
  assert.ok(!matchesFiles('*.md', 'docs/a.txt'))
  assert.ok(matchesFiles('specs/**', 'specs/v2/a.md'))
  assert.ok(!matchesFiles('specs/**', 'docs/specs/a.md'))
  assert.ok(matchesFiles('**/specs/*.md', 'docs/specs/a.md'))
  assert.ok(matchesFiles('**/specs/*.md', 'specs/a.md'))
  assert.ok(matchesFiles('*.docx; *.md', 'a.md'))
  assert.ok(matchesFiles('FS-??.md', 'FS-12.md'))
  assert.ok(!matchesFiles('FS-??.md', 'FS-123.md'))
  assert.ok(globToRegExp('a.b(c)').test('a.b(c)'), 'regex characters are literal')
})

test('prompts: the project file schema — version, limits, edits default to false', () => {
  const ok = ProjectPromptsSchema.parse({ version: 1, prompts: [{ title: 'Check FS', text: 'Check against the checklist.' }] })
  assert.equal(ok.prompts[0]!.edits, false)
  assert.ok(!ProjectPromptsSchema.safeParse({ version: 2, prompts: [] }).success)
  assert.ok(!ProjectPromptsSchema.safeParse({ version: 1, prompts: [{ title: '', text: 'x' }] }).success)
  assert.ok(!ProjectPromptsSchema.safeParse({ version: 1, prompts: [{ title: 'x', text: 'y'.repeat(4001) }] }).success)
  assert.ok(!PromptPresetSchema.safeParse({ id: 'bad id', title: 'x', text: 'y', edits: false }).success)
})

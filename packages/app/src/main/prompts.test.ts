import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PROJECT_PROMPTS_MAX_BYTES } from '@efpat/shared/prompts'
import { readProjectPrompts } from './prompts'

function project(content?: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'efpat-prompts-'))
  if (content !== undefined) {
    mkdirSync(join(dir, '.efpat'))
    writeFileSync(join(dir, '.efpat', 'prompts.json'), content)
  }
  return dir
}
const trusted = () => true
const untrusted = () => false

test('project prompts: no file — nothing; untrusted folder — not read', async () => {
  const empty = project()
  const file = project(JSON.stringify({ version: 1, prompts: [{ title: 'Check FS', text: 'Check.' }] }))
  try {
    assert.deepEqual(await readProjectPrompts(empty, trusted), { status: 'none' })
    assert.deepEqual(await readProjectPrompts('relative\\path', trusted), { status: 'none' })
    const r = await readProjectPrompts(file, untrusted)
    assert.equal(r.status, 'untrusted')
  } finally {
    rmSync(empty, { recursive: true, force: true })
    rmSync(file, { recursive: true, force: true })
  }
})

test('project prompts: trusted folder — prompts with ids, BOM is fine', async () => {
  const dir = project('﻿' + JSON.stringify({ version: 1, prompts: [{ title: 'Check FS', text: 'Check.', files: 'specs/**' }, { id: 'jira', title: 'Jira comment', text: 'As a comment.', edits: false }] }))
  try {
    const r = await readProjectPrompts(dir, trusted)
    assert.equal(r.status, 'ok')
    if (r.status !== 'ok') return
    assert.deepEqual(
      r.prompts.map((p) => [p.id, p.title, p.edits, p.files]),
      [
        ['project-1', 'Check FS', false, 'specs/**'],
        ['jira', 'Jira comment', false, undefined],
      ],
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('project prompts: broken JSON, wrong schema and a too large file are errors, not prompts', async () => {
  const dirs = [project('{ not json'), project(JSON.stringify({ version: 1, prompts: [{ title: '', text: 'x' }] })), project(' '.repeat(PROJECT_PROMPTS_MAX_BYTES + 1))]
  try {
    for (const d of dirs) assert.equal((await readProjectPrompts(d, trusted)).status, 'error')
  } finally {
    for (const d of dirs) rmSync(d, { recursive: true, force: true })
  }
})

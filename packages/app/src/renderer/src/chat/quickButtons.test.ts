import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { QuickButtonSchema, QuickButtonsSchema, type QuickButton } from '@efpat/shared/quickButtons'
import { buttonVisible, CODICON_ICONS, commandText, defaultButtons, effectiveButtons, newButtonId, QUICK_ICONS } from './quickButtons'

test('quick buttons: 100 icons, every codicon exists in the bundled font and has its own glyph', () => {
  assert.equal(QUICK_ICONS.length, 100)
  assert.equal(new Set(QUICK_ICONS).size, 100)
  const css = readFileSync(createRequire(import.meta.url).resolve('@vscode/codicons/dist/codicon.css'), 'utf8')
  const glyph = new Map([...css.matchAll(/\.codicon-([a-z0-9-]+):before\s*\{\s*content:\s*"([^"]+)"/g)].map((m) => [m[1]!, m[2]!]))
  const missing = CODICON_ICONS.filter((i) => !glyph.has(i))
  assert.deepEqual(missing, [])
  assert.equal(new Set(CODICON_ICONS.map((i) => glyph.get(i))).size, CODICON_ICONS.length, 'no two icons share a glyph')
})

test('quick buttons: the defaults are Handoff and Compact through a dialog, valid by the schema', () => {
  const d = defaultButtons()
  assert.deepEqual(
    d.map((b) => [b.command, b.icon, b.mode]),
    [
      ['handoff', 'hand', 'ask'],
      ['compact', 'pie', 'ask'],
    ],
  )
  for (const b of d) assert.ok(QuickButtonSchema.safeParse(b).success, b.id)
  assert.equal(effectiveButtons(null).length, 2)
  assert.equal(effectiveButtons(undefined).length, 2)
  assert.deepEqual(effectiveButtons([]), [])
})

test('quick buttons: the schema needs the field of its action and allows at most 4', () => {
  const base = { id: 'b1', label: 'Go', icon: 'rocket', mode: 'instant' as const }
  assert.ok(!QuickButtonSchema.safeParse({ ...base, action: 'command' }).success)
  assert.ok(!QuickButtonSchema.safeParse({ ...base, action: 'prompt', text: '  ' }).success)
  assert.ok(!QuickButtonSchema.safeParse({ ...base, action: 'app' }).success)
  assert.ok(QuickButtonSchema.safeParse({ ...base, action: 'app', appCommand: 'remote.chat' }).success)
  assert.ok(!QuickButtonSchema.safeParse({ ...base, action: 'command', command: 'a b' }).success, 'no spaces in a command name')
  const five = Array.from({ length: 5 }, (_, i) => ({ ...base, id: `b${i}`, action: 'prompt', text: 'x' }))
  assert.ok(!QuickButtonsSchema.safeParse({ items: five }).success)
  assert.ok(QuickButtonsSchema.safeParse({ items: null }).success)
})

test('quick buttons: visibility by chat and known commands; the command line', () => {
  const skill: QuickButton = { id: 'b1', label: 'Review', icon: 'checklist', action: 'command', command: 'review', mode: 'instant' }
  const prompt: QuickButton = { id: 'b2', label: 'Go on', icon: 'play', action: 'prompt', text: 'Continue.', mode: 'instant' }
  const compact = defaultButtons()[1]!
  assert.ok(buttonVisible(skill, true, []), 'list not known yet')
  assert.ok(!buttonVisible(skill, true, ['handoff']))
  assert.ok(buttonVisible(skill, true, ['review']))
  assert.ok(!buttonVisible(skill, false, ['review']), 'a chat without the agent has no skills')
  assert.ok(buttonVisible(prompt, false, []))
  assert.ok(buttonVisible(compact, true, ['handoff']), 'compact runs even when not listed')
  assert.equal(commandText(skill), '/review')
  assert.equal(commandText({ ...skill, text: 'only security' }, ' and tests '), '/review only security and tests')
  assert.equal(commandText(skill, '  '), '/review')
  assert.equal(newButtonId([skill, prompt, { ...prompt, id: 'b3' }]), 'b4')
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { effectiveBindings, formatKey, keyFromEvent, canonicalKey, defaultKeybindings, isModKey, terminalKeys } from './keybindings'

const ev = (code: string, mods: Partial<Record<'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey', boolean>> = {}) =>
  ({ code, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...mods }) as KeyboardEvent

test('keyFromEvent: по физической клавише, независимо от раскладки', () => {
  assert.equal(keyFromEvent(ev('KeyP', { ctrlKey: true, shiftKey: true })), 'ctrl+shift+p')
  assert.equal(keyFromEvent(ev('Backslash', { ctrlKey: true })), 'ctrl+\\')
  assert.equal(keyFromEvent(ev('Digit1', { ctrlKey: true })), 'ctrl+1')
  assert.equal(keyFromEvent(ev('F1')), 'f1')
  assert.equal(keyFromEvent(ev('ControlLeft', { ctrlKey: true })), null)
})

test('formatKey: вид для меню', () => {
  assert.equal(formatKey('ctrl+shift+p'), 'Ctrl+Shift+P')
  assert.equal(formatKey('ctrl+k ctrl+t'), 'Ctrl+K Ctrl+T')
})

test('effectiveBindings: пользовательские поверх стандартных, минус убирает стандартную', () => {
  const list = effectiveBindings([
    { key: 'ctrl+alt+p', command: 'workbench.quickOpen' },
    { key: 'ctrl+p', command: '-workbench.quickOpen' },
  ])
  assert.ok(list.some((b) => b.key === 'ctrl+alt+p' && b.command === 'workbench.quickOpen'))
  assert.ok(!list.some((b) => b.key === 'ctrl+p' && b.command === 'workbench.quickOpen'))
  assert.ok(list.some((b) => b.key === 'ctrl+e' && b.command === 'workbench.quickOpen'))
})

test('Windows: привязки по умолчанию после подстановки mod — прежние строки Ctrl', () => {
  const keys = defaultKeybindings('win32').map((b) => b.key)
  for (const k of ['ctrl+shift+p', 'ctrl+p', 'ctrl+b', 'ctrl+alt+b', 'ctrl+\\', 'ctrl+k ctrl+t', 'ctrl+k w', 'ctrl+alt+n', 'ctrl+tab', 'ctrl+shift+`'])
    assert.ok(keys.includes(k), k)
  assert.ok(!keys.some((k) => k.includes('mod') || k.includes('meta')))
  assert.ok(terminalKeys('win32').has('ctrl+shift+p'))
})

test('macOS: mod — ⌘, Ctrl+Tab остаётся; подписи значками; правило «-id» с любым порядком модификаторов', () => {
  const keys = defaultKeybindings('darwin').map((b) => b.key)
  assert.ok(keys.includes('shift+meta+p'))
  assert.ok(keys.includes('meta+k meta+t'))
  assert.ok(keys.includes('ctrl+tab'))
  assert.ok(keys.includes('ctrl+shift+`'))
  assert.equal(keyFromEvent(ev('KeyP', { metaKey: true, shiftKey: true })), 'shift+meta+p')
  assert.equal(formatKey('mod+shift+p', 'darwin'), '⇧⌘P')
  assert.equal(formatKey('ctrl+alt+mod+n', 'darwin'), '⌃⌥⌘N')
  assert.equal(formatKey('mod+k mod+t', 'darwin'), '⌘K ⌘T')
  assert.equal(formatKey('mod+enter', 'darwin'), '⌘↩')
  assert.equal(formatKey('mod+enter', 'win32'), 'Ctrl+Enter')
  const list = effectiveBindings([{ key: 'cmd+shift+p', command: '-workbench.showCommands' }], 'darwin')
  assert.ok(!list.some((b) => b.key === 'shift+meta+p' && b.command === 'workbench.showCommands'))
  assert.equal(canonicalKey('shift+ctrl+p', 'win32'), 'ctrl+shift+p')
  // в терминале macOS Ctrl — оболочке, приложению — ⌘
  assert.ok(terminalKeys('darwin').has('meta+p'))
  assert.ok(!terminalKeys('darwin').has('ctrl+p'))
  assert.equal(isModKey({ ctrlKey: false, metaKey: true }, 'darwin'), true)
  assert.equal(isModKey({ ctrlKey: false, metaKey: true }, 'win32'), false)
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setLang } from '@efpat/shared/i18n'
import { builtinPresets, PRESET_TEXTS } from './presets'

test('presets: every built-in has a model text in both languages, English without Cyrillic', () => {
  const ids = builtinPresets().map((p) => p.id)
  assert.equal(new Set(ids).size, ids.length, 'ids are unique')
  for (const id of ids) {
    assert.ok(PRESET_TEXTS.ru[id]?.trim(), `ru: ${id}`)
    assert.ok(PRESET_TEXTS.en[id]?.trim(), `en: ${id}`)
    assert.ok(!/[А-Яа-яЁё]/.test(PRESET_TEXTS.en[id]!), `en text of ${id} has Cyrillic`)
  }
  assert.deepEqual(Object.keys(PRESET_TEXTS.ru).sort(), Object.keys(PRESET_TEXTS.en).sort())
})

test('presets: the text follows the window language', () => {
  setLang('en')
  try {
    const p = builtinPresets()
    assert.equal(p.find((x) => x.id === 'tests')!.text, PRESET_TEXTS.en.tests)
    assert.ok(p.every((x) => !/[А-Яа-яЁё]/.test(x.label)), 'labels come from the dictionary')
  } finally {
    setLang('ru')
  }
  assert.equal(builtinPresets().find((x) => x.id === 'tests')!.text, PRESET_TEXTS.ru.tests)
})

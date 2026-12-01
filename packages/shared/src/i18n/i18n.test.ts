import { test } from 'node:test'
import assert from 'node:assert/strict'
import { lang, setLang, t, tp, locale } from './index'
import EN, { EN_PARTS } from './en'
import { extractKeys, leftovers, scan } from './scan'

const CYR = /[А-Яа-яЁё]/

test('t и tp: русский как есть, английский из словаря, подстановки, формы числа', () => {
  const was = lang()
  try {
    setLang('ru')
    assert.equal(t('Нет такого ключа {n}', { n: 3 }), 'Нет такого ключа 3')
    assert.equal(tp(1, 'запрос|запроса|запросов'), 'запрос')
    assert.equal(tp(3, 'запрос|запроса|запросов'), 'запроса')
    assert.equal(tp(11, 'запрос|запроса|запросов'), 'запросов')
    assert.equal(tp(21, 'запрос|запроса|запросов'), 'запрос')
    assert.equal(locale(), 'ru-RU')
    setLang('en')
    assert.equal(t('Нет такого ключа'), 'Нет такого ключа') // нет перевода — русский
    assert.equal(locale(), 'en-GB')
  } finally {
    setLang(was)
  }
})

test('разбор исходника: ключи t()/tp() и кириллица вне них', () => {
  const src = [
    "const a = t('Новый чат')",
    'const b = tp(n, "файл|файла|файлов")',
    "const c = 'Забыли перевести'",
    "log.info('в лог можно по-русски')",
    "const d = 'проект:' // i18n-ignore — синтаксис поиска",
    '// комментарий по-русски',
    '<span>Текст в JSX</span>',
  ].join('\n')
  assert.deepEqual(extractKeys(src), ['Новый чат', 'файл|файла|файлов'])
  assert.deepEqual(
    leftovers(src).map((l) => l.line),
    [3, 7],
  )
})

test('словарь: значения без кириллицы, одинаковый ключ — один перевод во всех частях', () => {
  const bad = Object.entries(EN).filter(([, v]) => CYR.test(v))
  assert.deepEqual(bad, [])
  const seen = new Map<string, string>()
  const conflicts: string[] = []
  for (const part of Object.values(EN_PARTS))
    for (const [k, v] of Object.entries(part)) {
      if (seen.has(k) && seen.get(k) !== v) conflicts.push(`${k}: «${seen.get(k)}» ≠ «${v}»`)
      seen.set(k, v)
    }
  assert.deepEqual(conflicts, [])
  // формы числа: в ключе с «|» — 3 русские формы, в переводе — 2 английские
  const forms = Object.entries(EN).filter(([k]) => k.includes('|') && !/\{|\|\|/.test(k))
  for (const [k, v] of forms) {
    assert.equal(k.split('|').length, 3, k)
    assert.equal(v.split('|').length, 2, `${k} → ${v}`)
  }
})

test('исходники: у каждого t()/tp() есть перевод, кириллицы вне t() нет', () => {
  const r = scan(EN)
  assert.deepEqual(
    r.missing.map((m) => `${m.file}: ${m.key}`),
    [],
  )
  assert.deepEqual(
    r.leftovers.map((l) => `${l.file}:${l.line}: ${l.text}`),
    [],
  )
})

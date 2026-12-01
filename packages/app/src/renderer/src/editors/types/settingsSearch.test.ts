import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CORE_TITLES, SETTINGS_GROUPS } from './settingsGroups'
import { markParts, matches, searchWords } from './settingsSearch'

test('поиск в настройках: слова запроса', () => {
  assert.deepEqual(searchWords(''), [])
  assert.deepEqual(searchWords('   '), [])
  assert.deepEqual(searchWords('  Прокси  Адрес '), ['прокси', 'адрес'])
  // «ё» равно «е»
  assert.deepEqual(searchWords('Тёмная'), ['темная'])
  // вставленный огромный текст не подвешивает окно: не больше 10 слов из первых 200 символов
  assert.equal(searchWords('а '.repeat(100_000)).length, 10)
  assert.ok(searchWords('я'.repeat(1_000_000))[0]!.length <= 200)
})

test('поиск в настройках: все слова должны быть в подписи или пояснении', () => {
  const words = searchWords('прокси адрес')
  assert.equal(matches(words, 'Адрес прокси'), true)
  // слова могут стоять в разных частях строки настройки
  assert.equal(matches(words, 'Прокси', 'Адрес сервера, через который идут запросы'), true)
  assert.equal(matches(words, 'Прокси', undefined), false)
  assert.equal(matches(searchWords('ТЕМА'), 'Тема', '«Как в системе» следует теме Windows'), true)
  assert.equal(matches(searchWords('темная'), 'Тёмная'), true)
  // пустой запрос — не поиск: ничего не «находит»
  assert.equal(matches([], 'Тема'), false)
})

test('поиск в настройках: подсветка найденных слов', () => {
  assert.deepEqual(markParts('Адрес прокси', searchWords('прокси')), [
    { text: 'Адрес ', hit: false },
    { text: 'прокси', hit: true },
  ])
  // регистр исходного текста сохраняется, каждое вхождение помечено
  assert.deepEqual(markParts('Тема: тёмная тема', searchWords('тема')), [
    { text: 'Тема', hit: true },
    { text: ': тёмная ', hit: false },
    { text: 'тема', hit: true },
  ])
  // пересекающиеся слова сливаются в один кусок
  assert.deepEqual(markParts('прокси', searchWords('прок окси')), [{ text: 'прокси', hit: true }])
  assert.deepEqual(markParts('Тема', []), [{ text: 'Тема', hit: false }])
  assert.deepEqual(markParts('', searchWords('тема')), [{ text: '', hit: false }])
  // склейка кусков всегда даёт исходный текст
  for (const [text, q] of [['Работать только при подключённом VPN', 'vpn при'], ['Размер шрифта', 'шрифт размер'], ['ABC', 'x']] as const)
    assert.equal(markParts(text, searchWords(q)).map((p) => p.text).join(''), text)
})

test('группы настроек: каждый раздел ядра входит ровно в одну группу', () => {
  const grouped = SETTINGS_GROUPS.flatMap((g) => [...g.sections])
  assert.deepEqual([...grouped].sort(), Object.keys(CORE_TITLES).sort())
  assert.equal(new Set(grouped).size, grouped.length, 'раздел не повторяется')
  assert.equal(new Set(SETTINGS_GROUPS.map((g) => g.id)).size, SETTINGS_GROUPS.length)
  for (const g of SETTINGS_GROUPS) assert.ok(g.title() && g.sections.length > 0, g.id)
})

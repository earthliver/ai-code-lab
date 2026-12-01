import { test } from 'node:test'
import assert from 'node:assert/strict'
import MarkdownIt from 'markdown-it'
import { escapeRawHtml } from './rawHtml'

// как просмотр .md (render.ts): HTML в тексте — разметка
const md = new MarkdownIt({ html: true, linkify: true })
/** Куски сырого HTML, которые markdown-it отдал бы в разметку. */
const rawHtml = (src: string): string[] =>
  md
    .parse(src, {})
    .flatMap((t) => [t, ...(t.children ?? [])])
    .filter((t) => t.type === 'html_block' || t.type === 'html_inline')
    .map((t) => t.content)

test('выгрузка в Markdown: теги из текста становятся текстом', () => {
  const src = 'Нажмите <button>Разрешить</button>.\n\n<dialog open><a href="https://x.test">ok</a></dialog>\n'
  const out = escapeRawHtml(src)
  assert.equal(out, 'Нажмите &lt;button>Разрешить&lt;/button>.\n\n&lt;dialog open>&lt;a href="https://x.test">ok&lt;/a>&lt;/dialog>\n')
  assert.ok(rawHtml(src).length > 0)
  assert.deepEqual(rawHtml(out), [])
  // на экране — тот же текст, что был в чате
  assert.match(md.render(out), /Нажмите &lt;button&gt;Разрешить&lt;\/button&gt;\./)
})

test('выгрузка в Markdown: блоки кода и `код` не трогаются', () => {
  const src = [
    'Тип `Array<string>` и ``a ` <b> ``.',
    '',
    '```html',
    '<div class="card"></div>',
    '```',
    '',
    '1. Шаг',
    '',
    '    ```ts',
    '    const m: Map<K, V> = new Map()',
    '    ```',
    '',
    '~~~',
    '<x-tag>',
    '~~~',
    '',
    'Абзац',
    '',
    '    <pre>отступ — тоже код</pre>',
    '',
  ].join('\n')
  assert.equal(escapeRawHtml(src), src)
})

test('выгрузка в Markdown: разметка ответа и сравнения остаются', () => {
  const src = [
    '# Заголовок',
    '',
    '- **жирный** и _курсив_, клавиша <kbd>Ctrl</kbd>',
    '- [ссылка](https://example.com), a < b, x<5, <https://example.com>',
    '',
    '| Имя | Число |',
    '|:----|------:|',
    '| `<T>` | 1 |',
    '',
  ].join('\n')
  const out = escapeRawHtml(src)
  // автоссылка <https://…> — не HTML, остаётся
  assert.equal(out, src.replace('<kbd>Ctrl</kbd>', '&lt;kbd>Ctrl&lt;/kbd>'))
  assert.deepEqual(rawHtml(out), [])
  // без тегов текст не меняется вовсе
  assert.equal(escapeRawHtml('a < b, x<5 и **жирный**'), 'a < b, x<5 и **жирный**')
})

test('выгрузка в Markdown: обратная косая черта и переводы строк CRLF', () => {
  assert.equal(escapeRawHtml('уже текст: \\<b>, а тут \\\\<i>'), 'уже текст: \\<b>, а тут \\\\&lt;i>')
  // экранированная кавычка кода не открывает
  assert.equal(escapeRawHtml('\\`<b>`'), '\\`&lt;b>`')
  assert.equal(escapeRawHtml('a <b>\r\n```\r\n<i>\r\n```\r\n'), 'a &lt;b>\r\n```\r\n<i>\r\n```\r\n')
})

test('выгрузка в Markdown: вид выгрузки транскрипта', () => {
  const src = [
    '# Сессия <b>',
    '',
    'C:\\proj · 19.10.2026',
    '',
    '## Запрос',
    '',
    'Сделай карточку <div class="permission">Разрешить?</div>',
    '',
    '> **Bash** `cat <file.txt`',
    '',
    'Ответ с `<T>` и **жирным**.',
    '',
  ].join('\n')
  const out = escapeRawHtml(src)
  assert.equal(out, src.replace('<b>', '&lt;b>').replace('<div class="permission">Разрешить?</div>', '&lt;div class="permission">Разрешить?&lt;/div>'))
  assert.deepEqual(rawHtml(out), [])
})

test('выгрузка в Markdown: хитрая разметка — сырого HTML не остаётся', () => {
  const cases = [
    // кавычка кода в адресе ссылки: markdown-it отдаёт её ссылке, а не коду
    '[a](x`y) <dialog open>окно</dialog> `',
    // комментарий был HTML-блоком, а после экранирования строка с отступом — продолжение абзаца
    '<!-- c -->\n    <dialog open>',
    // `код` через строку, а вторая строка начинается с тега: блок HTML прерывает абзац
    '`a\n<div>b`',
    // в таблице | делит ячейки и внутри `кода`
    '| `x | <dialog open> | y` |\n|---|---|---|\n',
    // ссылка-определение ломается от экранирования, и код с отступом становится текстом
    '[a]: <my url>\n    <dialog open>',
  ]
  for (const src of cases) {
    const out = escapeRawHtml(src)
    assert.deepEqual(rawHtml(out), [], src)
    assert.ok(out.includes('&lt;'), src)
  }
  // незакрытый блок кода тянется до конца — всё остальное тоже код
  const open = '```\nкод\n\n## Запрос\n\n<dialog open>'
  assert.equal(escapeRawHtml(open), open)
  assert.deepEqual(rawHtml(open), [])
})

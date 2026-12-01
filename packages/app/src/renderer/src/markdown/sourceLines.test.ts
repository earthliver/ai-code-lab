import { test } from 'node:test'
import assert from 'node:assert/strict'
import MarkdownIt from 'markdown-it'
import { sourceLines } from './sourceLines'

const render = (src: string) => {
  const m = new MarkdownIt({ html: true })
  m.core.ruler.push('efpat-source-lines', sourceLines)
  return m.render(src)
}

test('source lines: blocks carry their first and last line of the file', () => {
  const html = render('# Payment\n\nThe user confirms\nthe payment.\n\n- one\n- two\n\n```js\nx()\ny()\n```\n')
  assert.match(html, /<h1 data-line="1" data-line-end="1">/)
  assert.match(html, /<p data-line="3" data-line-end="4">The user confirms/)
  assert.match(html, /<ul data-line="6" data-line-end="8">/)
  assert.match(html, /<li data-line="6" data-line-end="6">/)
  // ограда — на <code>: enhance подсвечивает его содержимое, атрибуты остаются
  assert.match(html, /<code data-line="9" data-line-end="12" class="language-js">/)
})

test('source lines: table rows are mapped too', () => {
  const html = render('| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n')
  assert.match(html, /<table data-line="1" data-line-end="4">/)
  assert.match(html, /<tr data-line="4" data-line-end="4">/)
})

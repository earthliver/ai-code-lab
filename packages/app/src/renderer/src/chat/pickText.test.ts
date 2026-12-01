import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pickedFrom, pickPromptText } from './pickText'

test('pickedFrom: только своё сообщение со строками, обрезка; прочее — null', () => {
  assert.deepEqual(pickedFrom({ efpatPick: 1, selector: '#a > p', text: 'x', html: '<p>x</p>' }), { selector: '#a > p', text: 'x', html: '<p>x</p>' })
  assert.equal(pickedFrom({ efpatPick: 1, selector: 1, text: 'x', html: '' }), null)
  assert.equal(pickedFrom({ type: 'other' }), null)
  assert.equal(pickedFrom(null), null)
  assert.equal(pickedFrom({ efpatPick: 1, selector: 's'.repeat(900), text: '', html: '' })!.selector.length, 500)
})

test('pickPromptText: файл, селектор, текст и разметка', () => {
  const s = pickPromptText('report.html', { selector: 'body > h1', text: 'Итоги\n года', html: '<h1>Итоги</h1>' })
  assert.ok(s.startsWith('Элемент страницы report.html: body > h1\nТекст: «Итоги года»\n```html\n<h1>Итоги</h1>\n```'), s)
})

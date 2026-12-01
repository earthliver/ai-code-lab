import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sessionTitle } from './title'

test('заголовок сессии: одна строка, без невидимых и направления письма, не длиннее 120', () => {
  assert.equal(sessionTitle('НДС в отчёте по продажам'), 'НДС в отчёте по продажам')
  assert.equal(sessionTitle('  две\nстроки\tс табом '), 'две строки с табом')
  // направление письма и невидимые — убраны, частные символы — тоже
  assert.equal(sessionTitle('отчёт‮exe.cod'), 'отчётexe.cod')
  assert.equal(sessionTitle('a​bc'), 'abc')
  // разложенная «й» (и + бреве) — собирается, слово не рвётся
  assert.equal(sessionTitle('йод'), 'йод')
  assert.equal(sessionTitle('x'.repeat(200))?.length, 120)
  assert.equal(sessionTitle('​\n'), undefined)
  assert.equal(sessionTitle(42), undefined)
})

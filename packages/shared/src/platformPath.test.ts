import { test } from 'node:test'
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { foldsCase, isInsidePath, pathKey } from './platformPath'

test('pathKey: Windows — без учёта регистра всегда, Linux — с учётом', () => {
  assert.equal(pathKey('C:\\Work\\Repo', 'win32'), 'c:\\work\\repo')
  assert.equal(pathKey('/Home/X', 'linux'), '/Home/X')
  assert.equal(foldsCase('/anything', 'win32'), true)
  assert.equal(foldsCase('/anything', 'linux'), false)
})

test('isInsidePath: разделитель ОС, похожее имя соседней папки — не внутри', () => {
  const root = join(homedir(), 'efpat-proba')
  assert.equal(isInsidePath(root, join(root, 'a', 'b.txt')), true)
  assert.equal(isInsidePath(root, root), true)
  assert.equal(isInsidePath(root, root + '2'), false)
  assert.equal(isInsidePath(root, join(root, '..', 'x')), false)
})

test('macOS: загрузочный том APFS по умолчанию без учёта регистра', { skip: process.platform !== 'darwin' }, () => {
  // проба по настоящему тому: на этой машине — без учёта регистра (если том чувствителен — тест скажет об этом)
  assert.equal(foldsCase(homedir(), 'darwin'), true)
  assert.equal(isInsidePath(join(homedir(), 'Proj'), join(homedir(), 'proj', 'a')), true)
})

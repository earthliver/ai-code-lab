import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pathOps, relativePath } from './paths'

test('relativePath: папка чата с прямыми косыми, пути Claude Code — с обратными; регистр не важен', () => {
  assert.equal(relativePath('C:/tmp/efpat-sandbox/ui-rewind', 'C:\\tmp\\efpat-sandbox\\ui-rewind\\a.txt'), 'a.txt')
  assert.equal(relativePath('C:\\Tmp\\Repo\\', 'c:\\tmp\\repo\\src\\b.ts'), 'src\\b.ts')
  // вне корня и похожее имя папки — как есть
  assert.equal(relativePath('C:\\tmp\\repo', 'C:\\tmp\\repo2\\x.txt'), 'C:\\tmp\\repo2\\x.txt')
  assert.equal(relativePath('C:\\tmp\\repo', 'D:\\other\\y.txt'), 'D:\\other\\y.txt')
})

test('Windows: корень диска, соединение, вложенность, относительные ссылки', () => {
  const w = pathOps('win32')
  assert.equal(w.dirname('C:\\a\\b.txt'), 'C:\\a')
  assert.equal(w.dirname('C:\\b.txt'), 'C:\\')
  assert.equal(w.joinPath('C:/a', 'b'), 'C:\\a\\b')
  assert.equal(w.isInside('C:\\Repo', 'c:/repo/src/x'), true)
  assert.equal(w.isInside('C:\\repo', 'C:\\repo2\\x'), false)
  assert.equal(w.isAbsolutePath('C:\\x'), true)
  assert.equal(w.isAbsolutePath('\\\\srv\\share'), true)
  assert.equal(w.isAbsolutePath('/Users/x'), false)
  assert.equal(w.resolveRelative('C:\\docs\\a', '../img/p%20q.png'), 'C:\\docs\\img\\p q.png')
  assert.equal(w.relativeUrlPath('C:\\docs', 'C:\\docs\\a b\\c.md'), 'a%20b/c.md')
})

test('macOS: «/», корень «/», регистр не важен, обратная косая — часть имени', () => {
  const m = pathOps('darwin')
  assert.equal(m.normalizePath('/Users/x/a'), '/Users/x/a')
  assert.equal(m.basename('/Users/x/a.txt'), 'a.txt')
  assert.equal(m.basename('/Users/x/dir/'), 'dir')
  assert.equal(m.dirname('/Users/x/a.txt'), '/Users/x')
  assert.equal(m.dirname('/a.txt'), '/')
  assert.equal(m.dirname('/Users/x/'), '/Users')
  assert.equal(m.joinPath('/Users/x', 'a'), '/Users/x/a')
  assert.equal(m.joinPath('/', 'a'), '/a')
  assert.equal(m.extOf('/x/Report.MD'), 'md')
  assert.equal(m.samePath('/Users/X/Repo/', '/users/x/repo'), true)
  assert.equal(m.isInside('/Users/x/Repo', '/users/x/repo/src/a.ts'), true)
  assert.equal(m.isInside('/Users/x/repo', '/Users/x/repo2/a.ts'), false)
  assert.equal(m.isInside('/', '/etc'), true)
  // «\» в POSIX — символ имени, а не разделитель: «x\..\b» не выводит из папки
  assert.equal(m.isInside('/a/b', '/a/x\\..\\b/c'), false)
  assert.equal(m.basename('/a/x\\y'), 'x\\y')
  assert.equal(m.isAbsolutePath('/Users/x'), true)
  assert.equal(m.isAbsolutePath('C:\\x'), false)
  assert.equal(m.relativePath('/Users/x/Repo/', '/Users/x/repo/src/b.ts'), 'src/b.ts')
  assert.equal(m.relativePath('/Users/x/repo', '/Users/x/repo2/x.txt'), '/Users/x/repo2/x.txt')
  assert.equal(m.relativeUrlPath('/docs', '/docs/a b/c.md'), 'a%20b/c.md')
  assert.equal(m.relativeUrlPath('/docs', '/other/c.md'), 'c.md')
  assert.equal(m.resolveRelative('/docs/a', '../img/p%20q.png'), '/docs/img/p q.png')
  assert.equal(m.resolveRelative('/docs', '../../../x'), '/x')
  assert.equal(m.pathKey('/Users/X'), '/users/x')
})

test('Linux: регистр важен', () => {
  const l = pathOps('linux')
  assert.equal(l.samePath('/home/X', '/home/x'), false)
  assert.equal(l.isInside('/home/x', '/home/x/a'), true)
  assert.equal(l.pathKey('/Home'), '/Home')
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isBlockedPath, isDangerousPath, isInsideDir } from './dangerousPath'

// Пути — строками: до диска и сети здесь ничего не доходит (resolve — чистая работа со строкой).
// Проверки Windows — с семантикой win32 на любой ОС, проверки macOS — с darwin.
const W = 'win32' as const
const M = 'darwin' as const
const B = '\\'
const unc = (...parts: string[]) => B + B + parts.join(B)

test('опасный путь: UNC, путь устройства, пространство имён NT', () => {
  for (const p of [
    unc('host', 'share', 'x.md'),
    unc('host', 'share'),
    unc('host'),
    '//host/share/x.md',
    '\\/host/share',
    '/\\host\\share',
    unc('host@SSL@443', 'DavWWWRoot', 'a.txt'),
    unc('?', 'C:', 'x'),
    unc('?', 'UNC', 'host', 'share', 'x'),
    unc('.', 'pipe', 'x'),
    unc('.', 'C:', 'x'),
    '\\??\\C:\\x',
    '\\??\\UNC\\host\\share\\x',
    '\\\\\\host\\share',
    '//',
  ])
    assert.equal(isDangerousPath(p, W), true, p)
})

test('обычные пути не опасные', () => {
  for (const p of ['C:\\Users\\k\\.claude\\plans\\a.md', 'C:/tmp/x', 'c:\\', 'relative\\x.ts', 'src/a.ts', '\\x', 'C:x', '..\\..\\a', 'C:\\a\\..\\..\\\\host\\share'])
    assert.equal(isDangerousPath(p, W), false, p)
  assert.equal(isDangerousPath('', W), false)
})

test('относительный путь при сетевой текущей папке — опасный (после resolve он UNC)', () => {
  const cwd = process.cwd
  process.cwd = () => unc('host', 'share', 'dir')
  try {
    assert.equal(isDangerousPath('a.md', W), true)
    assert.equal(isDangerousPath('..\\b.md', W), true)
    assert.equal(isDangerousPath('C:\\local\\a.md', W), false)
  } finally {
    process.cwd = cwd
  }
})

test('внутри папки: регистр, слэши, «..», корень UNC со слэшем на конце', () => {
  assert.ok(isInsideDir('C:\\Users\\K\\.claude\\plans\\a.md', 'c:\\users\\k\\.claude\\plans', W))
  assert.ok(isInsideDir('C:/Users/k/.claude/plans/a.md', 'C:\\Users\\k\\.claude\\plans\\', W))
  assert.ok(isInsideDir('C:\\Users\\k\\.claude\\plans', 'C:\\Users\\k\\.claude\\plans', W))
  assert.ok(!isInsideDir('C:\\Users\\k\\.claude\\plans-old\\a.md', 'C:\\Users\\k\\.claude\\plans', W))
  assert.ok(!isInsideDir('C:\\Users\\k\\.claude\\plans\\..\\settings.json', 'C:\\Users\\k\\.claude\\plans', W))
  assert.ok(isInsideDir(unc('host', 'share', 'a'), unc('host', 'share'), W))
  assert.ok(isInsideDir(unc('host', 'share'), '//host/share/', W))
  assert.ok(!isInsideDir(unc('host', 'other', 'a'), unc('host', 'share'), W))
})

test('заблокированный путь: опасный и не внутри сетевой папки рабочей области', () => {
  const share = unc('fs01', 'team', 'proj')
  // обычные пути не блокируются никогда
  assert.equal(isBlockedPath('C:\\work\\a.ts', [], W), false)
  assert.equal(isBlockedPath('C:\\work\\a.ts', [share], W), false)
  // сетевой — блокируется без доверенных папок и при только локальных
  assert.equal(isBlockedPath(unc('evil', 's', 'a.md'), [], W), true)
  assert.equal(isBlockedPath(unc('evil', 's', 'a.md'), ['C:\\work'], W), true)
  // внутри сетевой папки, открытой пользователем, — можно (в любом написании)
  assert.equal(isBlockedPath(share + '\\src\\a.ts', [share], W), false)
  assert.equal(isBlockedPath('//FS01/team/proj/src/a.ts', [share], W), false)
  assert.equal(isBlockedPath(share, [share], W), false)
  // соседняя папка, другой хост, выход через «..», другое написание того же хоста — нет
  assert.equal(isBlockedPath(unc('fs01', 'team', 'proj2', 'a.ts'), [share], W), true)
  assert.equal(isBlockedPath(unc('evil', 'team', 'proj', 'a.ts'), [share], W), true)
  assert.equal(isBlockedPath(share + '\\..\\other\\a.ts', [share], W), true)
  assert.equal(isBlockedPath(unc('?', 'UNC', 'fs01', 'team', 'proj', 'a.ts'), [share], W), true)
  assert.equal(isBlockedPath('\\\\\\fs01\\team\\proj\\a.ts', [share], W), true)
})

test('macOS: UNC и NT по-прежнему опасны; /net, /Network и сетевые тома — тоже; обычные пути — нет', () => {
  for (const p of [unc('host', 'share', 'x.md'), '//host/share/x', '\\??\\C:\\x', '/net/fs01/team/a.md', '/Network/Servers/fs01/a', '/NET/fs01'])
    assert.equal(isDangerousPath(p, M), true, p)
  for (const p of ['/Users/k/.claude/plans/a.md', '/tmp/x', '/', 'relative/x.ts', '/Users/k/network/x', '/Volumes'])
    assert.equal(isDangerousPath(p, M), false, p)
})

test('macOS: том /Volumes — сетевой или неизвестный опасен, ссылка на загрузочный том — нет', { skip: process.platform !== 'darwin' }, () => {
  assert.equal(isDangerousPath('/Volumes/efpat-no-such-share/a.md', M), true)
  assert.equal(isDangerousPath('/Volumes/Macintosh HD/Users/k/a.md', M), false)
})

test('macOS: вложенность — POSIX, «\\» — часть имени, регистр не важен', () => {
  assert.ok(isInsideDir('/Users/K/.claude/plans/a.md', '/users/k/.claude/plans', M))
  assert.ok(isInsideDir('/Users/k/.claude/plans', '/Users/k/.claude/plans/', M))
  assert.ok(!isInsideDir('/Users/k/.claude/plans-old/a.md', '/Users/k/.claude/plans', M))
  assert.ok(!isInsideDir('/Users/k/.claude/plans/../settings.json', '/Users/k/.claude/plans', M))
  // обход через «\..\» в Windows-семантике здесь не работает: путь лежит в /a, а не в /a/b
  assert.ok(!isInsideDir('/a/x\\..\\b/c', '/a/b', M))
  assert.ok(isInsideDir('/Users/k/a', '/', M))
  // сетевая папка рабочей области разрешает свои файлы
  assert.equal(isBlockedPath('/net/fs01/team/proj/a.ts', ['/net/fs01/team/proj'], M), false)
  assert.equal(isBlockedPath('/net/fs01/team/other/a.ts', ['/net/fs01/team/proj'], M), true)
  assert.equal(isBlockedPath('/Users/k/work/a.ts', [], M), false)
})

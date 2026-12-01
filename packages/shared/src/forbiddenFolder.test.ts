import { test } from 'node:test'
import assert from 'node:assert/strict'
import { forbiddenFolder } from './forbiddenFolder'

// Проверка macOS — с семантикой darwin на любой ОС; дом и временная папка — из env, как подменяют проверки
const M = 'darwin' as const
const ENV = { HOME: '/Users/k', TMPDIR: '/efpat-no-such/T/' } as NodeJS.ProcessEnv

test('macOS: системные, временные, ~/Library, корзина, корень тома, весь дом — нельзя', () => {
  for (const p of [
    '/',
    '/System',
    '/System/Library/x',
    '/Library',
    '/Library/LaunchDaemons',
    '/Applications',
    '/Applications/Foo.app',
    '/usr/local/bin',
    '/etc',
    '/private/etc/hosts.d',
    '/opt/homebrew',
    '/tmp/x',
    '/private/tmp/x',
    '/efpat-no-such/T/run',
    '/Users/k',
    '/Users',
    '/Users/k/Library',
    '/Users/k/Library/Application Support/x',
    '/Users/k/Library/CloudStorage',
    '/Users/k/Library/CloudStorage/GoogleDrive-k',
    '/Users/k/.Trash/old',
    '/Volumes/Backup',
    // регистр не важен: APFS по умолчанию без учёта регистра
    '/system/library',
    '/users/k/library/x',
  ])
    assert.ok(forbiddenFolder(p, ENV, M), p)
})

test('macOS: обычные папки, рабочий OneDrive и его подпапки — можно', () => {
  for (const p of ['/Users/k/work/proj', '/Users/k/Documents', '/Users/Shared/team', '/Users/k/Library/CloudStorage/OneDrive-Contoso', '/Users/k/Library/CloudStorage/OneDrive-Contoso/Отчёты'])
    assert.equal(forbiddenFolder(p, ENV, M), null, p)
})

test('macOS: сетевые места и относительный путь — нельзя', () => {
  for (const p of ['/net/fs01/team', '/Network/Servers/fs01', '//host/share', 'relative/dir']) assert.ok(forbiddenFolder(p, ENV, M), p)
})

test('Windows: проверка прежняя (корень диска, профиль, AppData, сетевые пути)', { skip: process.platform !== 'win32' }, () => {
  const W = { USERPROFILE: 'C:\\Users\\k', APPDATA: 'C:\\Users\\k\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\k\\AppData\\Local', SystemRoot: 'C:\\Windows' } as NodeJS.ProcessEnv
  for (const p of ['C:\\', 'C:\\Users\\k', 'C:\\Users\\k\\AppData\\Local\\Temp\\x', 'C:\\Windows\\System32', '\\\\fs01\\team']) assert.ok(forbiddenFolder(p, W, 'win32'), p)
  assert.equal(forbiddenFolder('C:\\Users\\k\\work\\proj', W, 'win32'), null)
})

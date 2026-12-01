import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import iconv from 'iconv-lite'
import { detectEncoding, looksBinary } from './encoding'
import { applyEol, detectEol } from './eol'
import { readTextFile, writeTextFile } from './textFile'
import { createExcluder } from './excludes'
import { crawl, listDir } from './fileIndex'
import { isWatchableChild, watchRoots } from './watchRoots'

const dir = mkdtempSync(join(tmpdir(), 'efpat-files-'))

/** Прочитать, «отредактировать» (ничего не меняя) и сохранить — байты должны совпасть. */
async function roundTrip(name: string, bytes: Buffer): Promise<{ before: Buffer; after: Buffer; enc: string; eol: string }> {
  const p = join(dir, name)
  writeFileSync(p, bytes)
  const f = await readTextFile(p)
  const res = await writeTextFile(p, f.text, { encoding: f.encoding, eol: f.eol, expectedEtag: f.etag })
  assert.ok(res.ok)
  return { before: bytes, after: readFileSync(p), enc: f.encoding, eol: f.eol }
}

test('.ps1 в UTF-8 с BOM и CRLF сохраняется байт в байт', async () => {
  const text = '# Скрипт с кириллицей\r\nWrite-Host "Привет"\r\n'
  const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')])
  const r = await roundTrip('script.ps1', bytes)
  assert.equal(r.enc, 'utf8bom')
  assert.equal(r.eol, 'CRLF')
  assert.ok(r.after.equals(r.before))
})

test('UTF-8 без BOM и LF остаётся таким', async () => {
  const r = await roundTrip('a.py', Buffer.from('def f():\n    return "ок"\n', 'utf8'))
  assert.equal(r.enc, 'utf8')
  assert.equal(r.eol, 'LF')
  assert.ok(r.after.equals(r.before))
})

test('Windows-1251 распознаётся и сохраняется в ней же', async () => {
  const bytes = iconv.encode('Отчёт по проекту: сумма и сроки.\r\nВторая строка про запросы.\r\n', 'win1251')
  const r = await roundTrip('old.txt', bytes)
  assert.equal(r.enc, 'windows1251')
  assert.ok(r.after.equals(r.before))
})

test('UTF-16 LE с BOM сохраняется байт в байт', async () => {
  const bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), iconv.encode('Строка\r\nвторая\r\n', 'utf16le')])
  const r = await roundTrip('w.reg', bytes)
  assert.equal(r.enc, 'utf16le')
  assert.ok(r.after.equals(r.before))
})

test('двоичный файл распознаётся по NUL', () => {
  assert.ok(looksBinary(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0x0d])))
  assert.ok(!looksBinary(Buffer.from('обычный текст', 'utf8')))
  assert.equal(detectEncoding(Buffer.from('ascii only')), 'utf8')
})

test('detectEol: преобладающий и смешанный', () => {
  assert.deepEqual(detectEol('a\r\nb\r\nc\n'), { eol: 'CRLF', mixed: true })
  assert.deepEqual(detectEol('a\nb\n'), { eol: 'LF', mixed: false })
  assert.equal(applyEol('a\nb\r\nc', 'CRLF'), 'a\r\nb\r\nc')
})

test('конфликт: файл изменился на диске после чтения', async () => {
  const p = join(dir, 'conflict.txt')
  writeFileSync(p, 'one')
  const f = await readTextFile(p)
  await new Promise((r) => setTimeout(r, 20))
  writeFileSync(p, 'changed elsewhere!')
  const res = await writeTextFile(p, 'mine', { encoding: f.encoding, eol: f.eol, expectedEtag: f.etag })
  assert.equal(res.ok, false)
  const forced = await writeTextFile(p, 'mine', { encoding: f.encoding, eol: f.eol, expectedEtag: f.etag, force: true, backupDir: join(dir, 'bak') })
  assert.ok(forced.ok)
  assert.equal(readFileSync(p, 'utf8'), 'mine')
})

test('исключения и обход папок', async () => {
  const root = join(dir, 'proj')
  mkdirSync(join(root, 'src'), { recursive: true })
  mkdirSync(join(root, 'node_modules', 'x'), { recursive: true })
  writeFileSync(join(root, 'src', 'main.ts'), '')
  writeFileSync(join(root, 'README.md'), '')
  writeFileSync(join(root, 'node_modules', 'x', 'i.js'), '')
  const ex = createExcluder(['**/node_modules'])
  assert.ok(ex('node_modules'))
  assert.ok(ex('a/node_modules'))
  assert.ok(!ex('src'))
  const entries = await listDir(root, root, ['**/node_modules'])
  assert.deepEqual(entries.map((e) => e.name), ['src', 'README.md'])
  const { files } = await crawl([root], ['**/node_modules'])
  assert.deepEqual(files.map((f) => f.rel.replace(/\\/g, '/')).sort(), ['README.md', 'src/main.ts'])
})

test('обход профиля: AppData и корзина пропускаются, открытая сама папка AppData — нет', async () => {
  const root = join(dir, 'crawl-profile')
  mkdirSync(join(root, 'AppData', 'Local', 'cache'), { recursive: true })
  mkdirSync(join(root, '$Recycle.Bin'), { recursive: true })
  mkdirSync(join(root, 'apps'), { recursive: true })
  writeFileSync(join(root, 'AppData', 'Local', 'cache', 'blob'), '')
  writeFileSync(join(root, '$Recycle.Bin', 'old.txt'), '')
  writeFileSync(join(root, 'apps', 'app.ts'), '')
  const { files } = await crawl([root], [])
  assert.deepEqual(files.map((f) => f.rel.replace(/\\/g, '/')), ['apps/app.ts'])
  const inside = await crawl([join(root, 'AppData')], [])
  assert.deepEqual(inside.files.map((f) => f.rel.replace(/\\/g, '/')), ['Local/cache/blob'])
})

test('корни наблюдения: без рекурсии по корню, без ссылок, облачных и служебных папок', async () => {
  const root = join(dir, 'profile')
  for (const d of ['apps', 'AppData', 'Nextcloud2', 'OneDrive - Org', 'node_modules', 'secret', '.claude']) mkdirSync(join(root, d), { recursive: true })
  writeFileSync(join(root, '.claude.json'), '{}')
  // junction — так Node видит корни Nextcloud/OneDrive и «Application Data»: не папка, а ссылка
  symlinkSync(join(root, 'apps'), join(root, 'Application Data'), 'junction')
  const roots = await watchRoots([root], ['**/secret'])
  assert.deepEqual(roots.map((r) => `${r.path.slice(root.length + 1) || '.'} ${r.recursive}`).sort(), ['. false', '.claude true', 'apps true'])
  assert.ok(isWatchableChild('reports', []))
  assert.ok(!isWatchableChild('Nextcloud', []))
  assert.ok(!isWatchableChild('secret', ['**/secret']))
})

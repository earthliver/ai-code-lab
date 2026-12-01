import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileUrlToPath, linkTarget, splitLine } from './linkTarget'

const BS = String.fromCharCode(92)
/** путь Windows из записи с прямыми косыми — чтобы в тесте не считать обратные */
const w = (p: string) => p.split('/').join(BS)
const BASES = { cwd: w('D:/projects'), folders: [w('D:/projects')] }

test('веб-адреса и почта — в браузер, якорь и чужие схемы — никуда', () => {
  assert.deepEqual(linkTarget('https://wiki.example.com/x'), { kind: 'web', url: 'https://wiki.example.com/x' })
  assert.deepEqual(linkTarget('mailto:a@b.c'), { kind: 'web', url: 'mailto:a@b.c' })
  assert.deepEqual(linkTarget('#раздел', BASES), { kind: 'none' })
  assert.deepEqual(linkTarget('vscode://file/c:/x', BASES), { kind: 'none' })
  assert.deepEqual(linkTarget('javascript:alert(1)', BASES), { kind: 'none' })
  assert.deepEqual(linkTarget('', BASES), { kind: 'none' })
})

test('относительная ссылка — от папки чата, с номером строки из #L42', () => {
  assert.deepEqual(linkTarget('web-app/src/App.tsx#L42', BASES), { kind: 'file', paths: [w('D:/projects/web-app/src/App.tsx')], line: 42 })
  assert.deepEqual(linkTarget('web-app/src/App.tsx#L42-L55', BASES), { kind: 'file', paths: [w('D:/projects/web-app/src/App.tsx')], line: 42, endLine: 55 })
  assert.deepEqual(linkTarget('./docs/plan.md', BASES), { kind: 'file', paths: [w('D:/projects/docs/plan.md')] })
})

test('кандидаты: папка чата, папки рабочей области, папки над папкой чата — без повторов', () => {
  const t = linkTarget('packages/app/src/main.tsx', { cwd: w('D:/projects/efpat/packages/app'), folders: [w('D:/projects/efpat')] })
  assert.deepEqual(t, {
    kind: 'file',
    paths: [
      w('D:/projects/efpat/packages/app/packages/app/src/main.tsx'),
      w('D:/projects/efpat/packages/app/src/main.tsx'),
      w('D:/projects/efpat/packages/packages/app/src/main.tsx'),
      w('D:/projects/packages/app/src/main.tsx'),
    ],
  })
  // «..» поднимается, но не выше корня диска
  assert.deepEqual(linkTarget('../../../../x.md', { cwd: w('D:/a') }), { kind: 'file', paths: [w('D:/x.md')] })
})

test('полный путь Windows — как есть, в любом написании; кириллица и пробел раскодируются', () => {
  assert.deepEqual(linkTarget('C:/Users/x/file.md', BASES), { kind: 'file', paths: [w('C:/Users/x/file.md')] })
  assert.deepEqual(linkTarget('C:%5CUsers%5Cx%5Cfile.md', BASES), { kind: 'file', paths: [w('C:/Users/x/file.md')] })
  assert.deepEqual(linkTarget('d:/projects/efpat-rollout/PLAN.md#L10', BASES), { kind: 'file', paths: [w('d:/projects/efpat-rollout/PLAN.md')], line: 10 })
  assert.deepEqual(linkTarget('docs/%D0%9E%D1%82%D1%87%D1%91%D1%82.docx', BASES), { kind: 'file', paths: [w('D:/projects/docs/Отчёт.docx')] })
  assert.deepEqual(linkTarget('docs/My%20Report.docx', BASES), { kind: 'file', paths: [w('D:/projects/docs/My Report.docx')] })
  // одиночный % в имени — не кодировка
  assert.deepEqual(linkTarget('docs/100%.md', BASES), { kind: 'file', paths: [w('D:/projects/docs/100%.md')] })
})

test('путь Git Bash (/d/…) — сначала как диск, затем от папки чата', () => {
  assert.deepEqual(linkTarget('/d/projects/efpat-rollout/PLAN.md', BASES), {
    kind: 'file',
    paths: [w('D:/projects/efpat-rollout/PLAN.md'), w('D:/projects/d/projects/efpat-rollout/PLAN.md')],
  })
  // ведущая косая без буквы диска — от папки чата
  assert.deepEqual(linkTarget('/src/a.ts', BASES), { kind: 'file', paths: [w('D:/projects/src/a.ts')] })
})

test('file:// разворачивается в путь; сетевой путь остаётся сетевым (его остановит политика открытия)', () => {
  assert.equal(fileUrlToPath('file:///C:/Users/x/file.md'), 'C:/Users/x/file.md')
  assert.equal(fileUrlToPath('file://server/share/x.docx'), '//server/share/x.docx')
  assert.equal(fileUrlToPath('docs/a.md'), 'docs/a.md')
  assert.deepEqual(linkTarget('file:///d:/projects/x.md#L10', BASES), { kind: 'file', paths: [w('d:/projects/x.md')], line: 10 })
  assert.deepEqual(linkTarget('//server/share/x.docx', BASES), { kind: 'file', paths: [BS + BS + w('server/share/x.docx')] })
})

test('строка в хвосте: :42, :42:7, :42-55; двоеточие диска строкой не считается', () => {
  assert.deepEqual(splitLine('src/file.ts:42'), { path: 'src/file.ts', line: 42 })
  assert.deepEqual(splitLine('src/file.ts:42:7'), { path: 'src/file.ts', line: 42 })
  assert.deepEqual(splitLine('src/file.ts:42-55'), { path: 'src/file.ts', line: 42, endLine: 55 })
  assert.deepEqual(splitLine('C:/x/file.ts:42'), { path: 'C:/x/file.ts', line: 42 })
  assert.deepEqual(splitLine('C:/x/file.ts'), { path: 'C:/x/file.ts' })
  assert.deepEqual(splitLine('README.md#usage'), { path: 'README.md' })
  assert.deepEqual(splitLine('a.md#L7C3'), { path: 'a.md', line: 7 })
  assert.deepEqual(linkTarget('src/file.ts:42', BASES), { kind: 'file', paths: [w('D:/projects/src/file.ts')], line: 42 })
  // имя файла с точкой перед «:42» — не чужая схема
  assert.deepEqual(linkTarget('file.ts:42', BASES), { kind: 'file', paths: [w('D:/projects/file.ts')], line: 42 })
})

test('без папки чата и рабочей области относительную ссылку разрешить не от чего', () => {
  assert.deepEqual(linkTarget('docs/a.md'), { kind: 'none' })
})

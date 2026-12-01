import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { folderKey, WorkspaceService, workspaceId, workspaceName } from './workspaces'

test('workspaceId: не зависит от регистра, порядка и хвостового слэша', { skip: process.platform !== 'win32' }, () => {
  assert.equal(workspaceId(['C:\\Work\\A', 'C:\\Work\\B']), workspaceId(['c:\\work\\b\\', 'c:\\WORK\\a']))
  assert.equal(workspaceId([]), 'empty')
  assert.notEqual(workspaceId(['C:\\a']), workspaceId(['C:\\b']))
})

test('workspaceId в macOS: регистр (APFS), порядок и хвостовой слэш не важны', { skip: process.platform !== 'darwin' }, () => {
  assert.equal(workspaceId(['/Users/x/Work/A', '/Users/x/Work/B']), workspaceId(['/users/x/work/b/', '/USERS/x/WORK/a']))
  assert.notEqual(workspaceId(['/a']), workspaceId(['/b']))
})

test('workspaceName: одна папка и несколько', () => {
  // абсолютный путь своей ОС
  const abs = (...s: string[]) => join(process.platform === 'win32' ? 'C:\\' : '/', ...s)
  assert.equal(workspaceName([abs('apps', 'pulse')]), 'pulse')
  assert.equal(workspaceName([abs('apps', 'pulse'), abs('apps', 'dante')]), 'pulse и ещё 1')
  assert.equal(workspaceName([]), 'Без папки')
})

test('WorkspaceService: открытие, недавние, удаление папки, раскладка', () => {
  const root = mkdtempSync(join(tmpdir(), 'efpat-ws-'))
  const a = join(root, 'a')
  const b = join(root, 'b')
  mkdirSync(a)
  mkdirSync(b)
  const svc = new WorkspaceService(join(root, 'config'))
  const w1 = svc.open([a, b, a, join(root, 'нет такой')])
  assert.equal(w1.folders.length, 2)
  assert.equal(svc.getRecent()[0]!.id, w1.id)
  const w2 = svc.removeFolder(a.toUpperCase())
  assert.deepEqual(w2.folders.map(folderKey), [folderKey(b)])
  assert.throws(() => svc.loadLayout('../evil'))
  assert.equal(svc.loadLayout(w2.id), null)
  // недавние читаются заново из файла
  const again = new WorkspaceService(join(root, 'config'))
  assert.equal(again.getRecent().length, 2)
})

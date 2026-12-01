import { test } from 'node:test'
import assert from 'node:assert/strict'
import { defaultShell, familyOf } from './codeRun'

test('язык блока → семья консолей', () => {
  assert.equal(familyOf('powershell'), 'ps')
  assert.equal(familyOf('PS1'), 'ps')
  assert.equal(familyOf('bash'), 'sh')
  assert.equal(familyOf('bat'), 'cmd')
  assert.equal(familyOf('python'), undefined)
  assert.equal(familyOf(''), undefined)
})

test('консоль по умолчанию: выбранная, иначе своя для языка', () => {
  const all = ['powershell', 'pwsh', 'cmd', 'gitbash'] as const
  assert.equal(defaultShell('ps', all), 'pwsh')
  assert.equal(defaultShell('ps', ['powershell', 'cmd']), 'powershell')
  assert.equal(defaultShell('ps', all, 'powershell'), 'powershell')
  // выбранная раньше консоль пропала с машины — своя
  assert.equal(defaultShell('ps', ['powershell', 'cmd'], 'pwsh'), 'powershell')
  assert.equal(defaultShell('sh', all), 'gitbash')
  // bash без Git — блок не выполняется
  assert.equal(defaultShell('sh', ['powershell', 'cmd']), undefined)
  // но если выбрали для bash другую консоль сами — она
  assert.equal(defaultShell('sh', ['powershell', 'cmd'], 'powershell'), 'powershell')
  assert.equal(defaultShell('cmd', all), 'cmd')
})

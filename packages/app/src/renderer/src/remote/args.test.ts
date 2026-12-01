import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chatArgs, chatTermId, remoteName, serverArgs, serverTermId } from './args'

test('remote control: the session name has no control characters and a sane length', () => {
  assert.equal(remoteName('  Отчёт\tпо\nпродажам  '), 'Отчёт по продажам')
  assert.equal(remoteName('\u0007\u001b[31m'), '[31m')
  assert.equal(remoteName('   '), 'Code Lab')
  assert.equal(remoteName('x'.repeat(200)).length, 80)
})

test('remote control: the command lines of the server and of a chat', () => {
  assert.deepEqual(serverArgs('sales-report'), ['remote-control', '--name', 'sales-report'])
  const id = '0f8fad5b-d9cb-469f-a165-70867728950e'
  assert.deepEqual(chatArgs(id, 'Итоги по регионам'), ['--resume', id, '--remote-control', 'Итоги по регионам'])
  assert.throws(() => chatArgs('--dangerously-skip-permissions', 'x'), /not a session id/)
  assert.throws(() => chatArgs(`${id} --x`, 'x'))
  assert.equal(chatTermId(id), `rc-chat-${id}`)
})

test('remote control: one server tab per folder, case does not matter', () => {
  assert.equal(serverTermId('C:\\Projects\\Sales'), serverTermId('c:\\projects\\sales'))
  assert.notEqual(serverTermId('C:\\Projects\\Sales'), serverTermId('C:\\Projects\\Other'))
  assert.match(serverTermId('C:\\x'), /^rc-server-[0-9a-z]+$/)
})

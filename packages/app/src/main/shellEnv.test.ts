import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseShellEnv } from './shellEnv'

test('окружение входа: только между маркерами, значения с «=» и переводами строк целиком', () => {
  const mark = '__EFPAT_ENV_x__'
  const out = `Last login: …\nпривет из .zshrc\n${mark}PATH=/opt/homebrew/bin:/usr/bin\0HTTPS_PROXY=http://proxy.example.com:8080\0A=b=c\0MULTI=1\n2\0${mark}хвост`
  assert.deepEqual(parseShellEnv(out, mark), { PATH: '/opt/homebrew/bin:/usr/bin', HTTPS_PROXY: 'http://proxy.example.com:8080', A: 'b=c', MULTI: '1\n2' })
  // маркеров нет (оболочка упала, тайм-аут) — ничего
  assert.deepEqual(parseShellEnv('PATH=/x', mark), {})
})

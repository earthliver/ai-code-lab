import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readJson, renameRetry, writeJsonAtomic } from './jsonFile'

const busy = (code: string) => Object.assign(new Error(`${code}: operation not permitted`), { code })

test('атомарная запись переживает занятый файл: EPERM при переименовании повторяется', () => {
  const dir = mkdtempSync(join(tmpdir(), 'efpat-json-'))
  try {
    const file = join(dir, 'settings.json')
    let fails = 2
    writeJsonAtomic(file, { a: 1 }, (from, to) => {
      // так отвечает Windows, пока антивирус держит только что записанный файл
      if (fails-- > 0) throw busy('EPERM')
      renameSync(from, to)
    })
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { a: 1 })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('переименование: другая ошибка — сразу, занятость дольше повторов — ошибка наружу', () => {
  let calls = 0
  assert.throws(
    () =>
      renameRetry('a', 'b', () => {
        calls++
        throw busy('ENOENT')
      }),
    /ENOENT/,
  )
  assert.equal(calls, 1)
  calls = 0
  assert.throws(
    () =>
      renameRetry('a', 'b', () => {
        calls++
        throw busy('EBUSY')
      }),
    /EBUSY/,
  )
  assert.equal(calls, 10)
})

test('чтение: файл с BOM (Блокнот, PowerShell 5.1) читается, а не уходит в .broken', () => {
  const dir = mkdtempSync(join(tmpdir(), 'efpat-json-'))
  try {
    const file = join(dir, 'trust.json')
    writeFileSync(file, '\uFEFF["D:\\\\projects"]', 'utf8')
    assert.deepEqual(readJson(file), ['D:\\projects'])
    assert.ok(existsSync(file))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

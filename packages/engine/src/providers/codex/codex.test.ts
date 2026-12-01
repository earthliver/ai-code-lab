import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EngineContext } from '../../context'
import { checkCodex, codexModelIds, codexVerdict } from './account'
import { findCodexExe } from './rpc'

const FAKE = join(import.meta.dirname, '..', '..', 'testing', 'fakeCodex.mjs')

function ctx(codexExe: string | null): EngineContext {
  return {
    claudeExe: 'claude.exe',
    proxy: { url: null, noProxy: '' },
    appVersion: 'test',
    fetch: globalThis.fetch,
    directFetch: globalThis.fetch,
    grokExe: null,
    codexExe,
    transcriptsDir: '',
    claudeConfigDir: '',
    log: () => undefined,
  } as EngineContext
}

test('codex: account verdict — any ChatGPT plan or an API key passes; no login does not', () => {
  const ok = codexVerdict({ account: { type: 'chatgpt', email: 'x@example.com', planType: 'team', workspaceName: 'Example' }, requiresOpenaiAuth: true }, ['gpt-6.2-sol'])
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.identity, { email: 'x@example.com', organization: 'Example', plan: 'team' })
  assert.deepEqual(ok.models, ['gpt-6.2-sol'])
  for (const planType of ['plus', 'pro', 'free', 'enterprise']) assert.equal(codexVerdict({ account: { type: 'chatgpt', email: 'me@gmail.com', planType }, requiresOpenaiAuth: true }).ok, true, planType)
  const key = codexVerdict({ account: { type: 'apiKey' }, requiresOpenaiAuth: true })
  assert.equal(key.ok, true)
  assert.match(key.message, /apiKey/)
  const none = codexVerdict({ account: null, requiresOpenaiAuth: true })
  assert.equal(none.ok, false)
  assert.equal(none.signedIn, false)
  assert.match(none.message, /codex login/)
})

test('codex: models — visible ones, the default first', () => {
  assert.deepEqual(
    codexModelIds({ data: [{ id: 'a', isDefault: false }, { id: 'b', isDefault: true }, { id: 'c', hidden: true }] }),
    ['b', 'a'],
  )
})

test('codex: «Check» talks to app-server — who is signed in and which models; no CLI — a clear message', async () => {
  const r = await checkCodex(ctx(FAKE))
  assert.equal(r.ok, true, r.message)
  assert.equal(r.identity?.plan, 'team')
  assert.deepEqual(r.models, ['gpt-6.2-sol', 'gpt-6.2-astra'])
  const missing = await checkCodex(ctx(null))
  assert.equal(missing.ok, false)
  assert.match(missing.message, /не найден/)
})

test('codex на macOS: обёртка npm из PATH → бинарник пакета платформы; чужой скрипт «codex» пропускается', { skip: process.platform === 'win32' }, () => {
  const root = mkdtempSync(join(tmpdir(), 'efpat-codex-'))
  try {
    const pkg = join(root, 'lib', 'node_modules', '@openai', 'codex')
    const triple = `${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-apple-darwin`
    const bin = join(pkg, 'node_modules', '@openai', `codex-darwin-${process.arch}`, 'vendor', triple, 'codex', 'codex')
    mkdirSync(join(pkg, 'bin'), { recursive: true })
    mkdirSync(join(bin, '..'), { recursive: true })
    writeFileSync(join(pkg, 'bin', 'codex.js'), '#!/usr/bin/env node\n')
    // заголовок Mach-O 64 (cffaedfe) — как у настоящего бинарника
    writeFileSync(bin, Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0, 0, 0, 0]))
    chmodSync(bin, 0o755)
    const shims = join(root, 'shims')
    mkdirSync(shims)
    writeFileSync(join(shims, 'codex'), '#!/bin/bash\nexec codex "$@"\n')
    chmodSync(join(shims, 'codex'), 0o755)
    mkdirSync(join(root, 'bin'))
    symlinkSync(join(pkg, 'bin', 'codex.js'), join(root, 'bin', 'codex'))
    const env = { HOME: root, PATH: `${shims}:${join(root, 'bin')}` }
    assert.equal(findCodexExe(env, 'darwin'), realpathOf(bin))
    // на машине с настоящим codex в Homebrew найдётся он — тогда эта проверка не о чем
    if (!['/opt/homebrew/bin/codex', '/usr/local/bin/codex', '/opt/homebrew/lib/node_modules/@openai/codex', '/usr/local/lib/node_modules/@openai/codex'].some((p) => existsSync(p)))
      assert.equal(findCodexExe({ HOME: root, PATH: shims }, 'darwin'), null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

function realpathOf(p: string): string {
  return realpathSync(p)
}

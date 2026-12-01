import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { accountUsable, modelOptionsOf } from '@efpat/shared/accounts'
import { AccountStore, type SecretCipher } from './accounts'

/** Шифр для теста: обратимый, но заметный (в приложении — safeStorage/DPAPI). */
const cipher = (available = true): SecretCipher => ({
  available: () => available,
  encrypt: (s) => Buffer.from(`enc:${s}`).toString('base64').split('').reverse().join(''),
  decrypt: (s) => Buffer.from(s.split('').reverse().join(''), 'base64').toString().replace(/^enc:/, ''),
})

test('Kimi Code: адрес по умолчанию — международный, чужой не принимается, смена адреса сбрасывает проверку', () => {
  const dir = mkdtempSync(join(tmpdir(), 'efpat-acc-'))
  try {
    const store = new AccountStore(dir, join(dir, 'homes'), cipher())
    const k = store.add({ provider: 'kimi-code' })
    assert.equal(k.baseUrl, 'https://api.kimi.ai/coding/')
    assert.throws(() => store.add({ provider: 'kimi-code' }), /уже добавлен/)
    assert.throws(() => store.update(k.id, { baseUrl: 'https://evil.example/coding/' }), /Адрес Kimi Code/)
    assert.equal(store.update(k.id, { baseUrl: 'https://api.kimi.com/coding/' }).baseUrl, 'https://api.kimi.com/coding/')
    assert.match(accountUsable(store.list().find((a) => a.id === k.id)!) ?? '', /ключ/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('аккаунты: основной Claude есть всегда, ключ хранится только зашифрованным', () => {
  const dir = mkdtempSync(join(tmpdir(), 'efpat-acc-'))
  try {
    const store = new AccountStore(dir, join(dir, 'homes'), cipher())
    assert.equal(store.list()[0]!.id, 'claude-main')
    assert.throws(() => store.remove('claude-main'), /не удаляется/)

    const a = store.add({ provider: 'anthropic-api' })
    assert.equal(a.hasKey, false)
    const withKey = store.setKey(a.id, '  sk-ant-api03-SECRETSECRET1234 ')
    assert.equal(withKey.hasKey, true)
    assert.equal(withKey.keyHint, 'sk-ant…1234')
    assert.equal(store.secret(a.id), 'sk-ant-api03-SECRETSECRET1234')
    const onDisk = readFileSync(join(dir, 'accounts.json'), 'utf8') + readFileSync(join(dir, 'secrets.json'), 'utf8')
    assert.ok(!onDisk.includes('SECRETSECRET'), 'ключа в открытом виде на диске нет')
    // после перезапуска ключ читается
    const again = new AccountStore(dir, join(dir, 'homes'), cipher())
    assert.equal(again.secret(a.id), 'sk-ant-api03-SECRETSECRET1234')

    assert.throws(() => store.setKey(a.id, 'abc'), /неполным|пробелов/)
    assert.throws(() => store.setKey('claude-main', 'sk-ant-api03-xxxxxxxx'), /нет ключа/)
    store.setKey(a.id, '')
    assert.equal(store.get(a.id)!.hasKey, false)

    const r = store.remove(a.id)
    assert.equal(r.home, undefined)
    assert.equal(store.get(a.id), undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('аккаунты: без шифрования ключ не сохраняется; Grok один и в своей папке; адрес OpenAI-совместимого сервиса проверяется', () => {
  const dir = mkdtempSync(join(tmpdir(), 'efpat-acc-'))
  try {
    const store = new AccountStore(dir, join(dir, 'homes'), cipher(false))
    const o = store.add({ provider: 'openai-api', label: 'Рабочий OpenAI' })
    assert.equal(o.label, 'Рабочий OpenAI')
    // Windows — DPAPI, macOS — Связка ключей
    assert.throws(() => store.setKey(o.id, 'sk-proj-abcdefghijkl'), process.platform === 'darwin' ? /Связка ключей/ : /DPAPI/)

    const g = store.add({ provider: 'grok-subscription' })
    assert.equal(g.isolated, true)
    assert.ok(store.homeOf(g.id).startsWith(join(dir, 'homes')))
    assert.throws(() => store.add({ provider: 'grok-subscription' }), /уже добавлен/)
    // Codex — обычный вход пользователя (~/.codex): без своей папки, один; в чат — только после успешной «Проверить»
    const cx = store.add({ provider: 'codex-chatgpt' })
    assert.ok(!cx.isolated)
    assert.throws(() => store.add({ provider: 'codex-chatgpt' }), /уже добавлен/)
    assert.match(accountUsable(cx) ?? '', /Проверить/)
    const cxOk = store.recordCheck(cx.id, { ok: true, message: 'ok', signedIn: true, identity: { email: 'x@example.com', plan: 'team' }, models: ['gpt-6.2-sol', 'gpt-7-preview'] })
    assert.equal(accountUsable(cxOk), null)
    assert.deepEqual(modelOptionsOf(cxOk).map((m) => m.displayName), ['GPT-6.2-Sol', 'gpt-7-preview'], 'модели — из проверки, известные — со своим названием')
    assert.throws(() => store.homeOf('../evil'), /нет своей папки|Недопустимая/)

    assert.throws(() => store.add({ provider: 'local-openai', baseUrl: 'http://api.example.com/v1' }), /https/)
    assert.equal(store.add({ provider: 'local-openai', baseUrl: 'https://api.deepseek.com/v1' }).baseUrl, 'https://api.deepseek.com/v1')
    const l = store.add({ provider: 'local-openai', baseUrl: 'http://localhost:11434/v1/' })
    assert.equal(l.baseUrl, 'http://localhost:11434/v1')
    const checked = store.recordCheck(l.id, { ok: true, message: 'ok', models: ['qwen', 'llama'] })
    assert.equal(checked.model, 'qwen', 'первая модель сервера становится моделью по умолчанию')

    const extra = store.add({ provider: 'claude-subscription' })
    assert.equal(extra.isolated, true)
    store.recordCheck(extra.id, { ok: true, message: 'ok', signedIn: true, identity: { email: 'x@example.com' } })
    assert.equal(store.get(extra.id)!.signedIn, true)
    assert.ok(store.remove(extra.id).home)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

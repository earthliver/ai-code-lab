// Codex в окне на подделке app-server (packages/engine/src/testing/fakeCodex.mjs, EFPAT_CODEX_EXE): аккаунт и
// «Проверить», чат-агент — подтверждение команды карточкой, ответ потоком, режимы без «Планирования», лимиты подписки
// в шапке чата, журнал чата в «Чатах», щелчок по сессии в «Чатах» — вкладка чата с прошлой перепиской. Настоящий Codex и
// сеть не нужны; всё во временной папке.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright'
import { removeTmp } from './tmp'
import { ELECTRON } from './electronPath'

const ROOT = resolve(import.meta.dirname, '..')
const FAKE = join(ROOT, 'packages', 'engine', 'src', 'testing', 'fakeCodex.mjs')

function assertSafe(...paths: string[]): void {
  const tmp = realpathSync(tmpdir()).toLowerCase()
  for (const p of paths) if (!realpathSync(p).toLowerCase().startsWith(tmp)) throw new Error(`E2E: путь вне временной папки — ${p}`)
}

async function until<T>(what: string, fn: () => Promise<T>, ok: (v: T) => boolean, ms = 15_000): Promise<T> {
  const end = Date.now() + ms
  let last: T
  do {
    last = await fn()
    if (ok(last)) return last
    await new Promise((r) => setTimeout(r, 200))
  } while (Date.now() < end)
  throw new Error(`E2E: не дождались — ${what}; последнее: ${JSON.stringify(last!).slice(0, 400)}`)
}

test('Codex: аккаунт, проверка входа, чат-агент с подтверждением команды, лимиты, журнал', { timeout: 180_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'efpat-e2e-codex-'))
  const data = join(dir, 'data')
  const claude = join(dir, 'claude')
  const ws = join(dir, 'ws')
  const transcripts = join(dir, 'transcripts')
  for (const d of [data, claude, ws, transcripts]) mkdirSync(d, { recursive: true })
  assertSafe(data, claude, ws)

  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE' && !k.startsWith('VSCODE_') && k !== 'EFPAT_LANG') env[k] = v
  Object.assign(env, {
    EFPAT_DATA_DIR: data,
    EFPAT_CLAUDE_DIR: claude,
    CLAUDE_CONFIG_DIR: claude,
    EFPAT_NO_THROTTLE: '1',
    EFPAT_NO_OS_NOTICE: '1',
    EFPAT_CODEX_EXE: FAKE,
    EFPAT_TRANSCRIPTS_DIR: transcripts,
    FAKE_CODEX: '{}',
  })

  let app: ElectronApplication | undefined
  try {
    app = await _electron.launch({ executablePath: ELECTRON, args: [join(ROOT, 'packages', 'app'), ws], env, timeout: 60_000 })
    const win: Page = await app.firstWindow()
    await win.waitForSelector('.activitybar', { timeout: 60_000 })
    const invoke = (channel: string, req: unknown) =>
      win.evaluate(
        async ([c, r]) => {
          const res = await (window as any).efpat.invoke(c, r)
          if (!res.ok) throw new Error(res.error.message)
          return res.value
        },
        [channel, req] as const,
      )

    // 1) аккаунт Codex: добавляется (один), «Проверить» — вход ChatGPT и модели из Codex
    const acc = (await invoke('accounts.add', { provider: 'codex-chatgpt' })) as { id: string; isolated?: boolean }
    assert.ok(!acc.isolated, 'вход — обычный ~/.codex, без своей папки')
    const check = (await win.evaluate((id) => (window as any).__efpatDebug.engineCall('account.check', { id }), acc.id)) as { ok: boolean; message: string }
    assert.equal(check.ok, true, check.message)
    await win.evaluate(() => (window as any).__efpatDebug.open('accounts', {}))
    const card = win.locator('.acc-card.codex-chatgpt')
    await card.waitFor({ timeout: 15_000 })
    await until('учётка и план в карточке', () => card.innerText(), (s) => s.includes('x@example.com') && s.includes('team') && s.includes('~\\.codex'), 15_000)
    assert.deepEqual(await card.locator('select option').allTextContents(), ['GPT-6.2-Sol', 'GPT-6.2-Astra'], 'модели — из model/list, видимые')

    // 2) чат с Codex: агент, режимы без «Планирования»
    await win.evaluate(([a, cwd]) => (window as any).__efpatDebug.open('chat', { chatId: 'e2e-codex', provider: 'codex-chatgpt', accountId: a, cwd, surface: 'agent', mode: 'default' }), [acc.id, ws] as const)
    const chat = win.locator('.chat').last()
    const input = chat.locator('.composer-input')
    await input.waitFor({ timeout: 30_000 })
    await chat.locator('.chat-empty h2', { hasText: 'Чат с Codex' }).waitFor({ timeout: 15_000 })
    const modes = await chat.locator('select[title="Режим разрешений"] option').allTextContents()
    assert.ok(modes.includes('Спрашивать') && modes.includes('Принимать правки') && !modes.includes('Планирование'), modes.join(', '))

    // 3) запрос с командой: карточка подтверждения → «Разрешить» → вывод команды и ответ
    await input.fill('approve please')
    await input.press('Enter')
    const permission = chat.locator('.interaction.permission')
    await permission.waitFor({ timeout: 30_000 })
    assert.match(await permission.innerText(), /Codex просит выполнить команду[\s\S]*Set-Content hello\.txt hi/)
    await permission.locator('button', { hasText: 'Разрешить' }).first().click()
    await chat.locator('.chat-md', { hasText: 'echo: file created' }).waitFor({ timeout: 30_000 })
    await chat.locator('.tool-card .tool-title', { hasText: 'PowerShell' }).first().waitFor({ timeout: 10_000 })
    // лимиты подписки Codex — в шапке этого чата (общие лимиты Claude в строке состояния не трогаются)
    await chat.locator('.chat-head, .chat-header, .chat-bar').first().waitFor({ timeout: 5_000 }).catch(() => undefined)
    await until('лимиты Codex в шапке чата', () => chat.innerText(), (s) => /Codex: 5 ч 12% · 7 дн 3%/.test(s), 15_000)
    // модуль «Строка лимитов»: на вкладке Codex внизу — его модель и лимиты, а не подписки Claude
    await until('строка лимитов — Codex', () => win.locator('.statusbar .status-right').innerText(), (s) => /Codex 5ч 12% · нед 3%/.test(s) && /Codex · /.test(s), 15_000)

    // 4) обычный ответ потоком; журнал чата — в «Чатах» (поиск находит запрос)
    await input.fill('hello codex')
    await input.press('Enter')
    await chat.locator('.chat-md', { hasText: 'echo: hello codex' }).waitFor({ timeout: 30_000 })
    const nativeId = await win.evaluate(() => (window as any).__efpatDebug.chat('e2e-codex').info?.nativeId)
    assert.match(String(nativeId), /^thread-/)
    // название сессии в «Чатах» — по первому запросу; ищем её по id разговора Codex (= id журнала)
    const listed = await until(
      'журнал Codex в истории',
      () => win.evaluate(() => (window as any).__efpatDebug.historyCall('sessions.list', { limit: 50 })),
      (r: any) => (r?.sessions ?? []).some((s: any) => s.nativeId === nativeId),
      60_000,
    )
    const session = (listed as any).sessions.find((s: any) => s.nativeId === nativeId)
    assert.equal(session.source, 'app')
    assert.match(String(session.title), /approve please/)

    // 5) вкладку закрыли — щелчок по сессии в «Чатах» открывает её вкладкой чата (не транскриптом): превью с прошлой
    // перепиской из журнала приложения; первое сообщение превращает превью в постоянную вкладку
    // индекс дочитывает журнал не сразу — сессию открываем, когда в нём оба ответа
    await until(
      'ответы Codex в индексе',
      () => win.evaluate((k) => (window as any).__efpatDebug.historyCall('transcript', { key: k, agentId: '' }), `app:${nativeId}`),
      (v: any) => JSON.stringify(v?.items ?? []).includes('echo: hello codex'),
      30_000,
    )
    await win.evaluate(() => (window as any).__efpatDebug.dock().getPanel('chat:e2e-codex')?.api.close())
    await until('чат закрыт', () => win.locator('.chat').count(), (n) => n === 0, 10_000)
    await win.locator('.activity-item[title="Чаты"]').click()
    const row = win.locator('.session-row', { hasText: 'approve please' })
    await row.waitFor({ timeout: 30_000 })
    await row.click()
    const again = win.locator('.chat').last()
    await again.locator('.chat-past').waitFor({ timeout: 30_000 })
    await again.locator('.chat-md', { hasText: 'echo: hello codex' }).waitFor({ timeout: 10_000 })
    assert.equal(await win.locator('.transcript').count(), 0, 'транскрипт не открывался')
    const tabOf = () =>
      win.evaluate((id) => {
        const p = (window as any).__efpatDebug.dock().panels.find((x: any) => x.params?.__type === 'chat' && x.params?.nativeId === id)
        return p ? { preview: !!p.params.__preview, provider: p.params.provider } : null
      }, nativeId)
    assert.deepEqual(await tabOf(), { preview: true, provider: 'codex-chatgpt' })
    // повторный щелчок — та же вкладка, второй чат не поднимается
    await row.click()
    assert.equal(await win.locator('.chat').count(), 1)
    const input2 = again.locator('.composer-input')
    await input2.fill('after reopen')
    await input2.press('Enter')
    await again.locator('.chat-md', { hasText: 'echo: after reopen' }).waitFor({ timeout: 30_000 })
    assert.deepEqual(await tabOf(), { preview: false, provider: 'codex-chatgpt' }, 'после сообщения — постоянная вкладка')
  } finally {
    await app?.close().catch(() => undefined)
    removeTmp(dir)
  }
})

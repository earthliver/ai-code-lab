// «Работать только при подключённом VPN»: «контроллер домена» — TCP-сервер на 127.0.0.1, модель — поддельный сервер
// (локальная модель). Есть сеть — чат отвечает; сеть пропала посреди ответа — ход остановлен, в чате предупреждение,
// новое сообщение не уходит; сеть вернулась — снова отвечает. Всё во временной папке.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright'
import { startFakeLlm } from '../packages/engine/src/testing/fakeLlm'
import { removeTmp } from './tmp'

const ROOT = resolve(import.meta.dirname, '..')

function assertSafe(...paths: string[]): void {
  const tmp = realpathSync(tmpdir()).toLowerCase()
  for (const p of paths) if (!realpathSync(p).toLowerCase().startsWith(tmp)) throw new Error(`E2E: путь вне временной папки — ${p}`)
}

async function until<T>(what: string, fn: () => Promise<T>, ok: (v: T) => boolean, ms = 20_000): Promise<T> {
  const end = Date.now() + ms
  let last: T
  do {
    last = await fn()
    if (ok(last)) return last
    await new Promise((r) => setTimeout(r, 200))
  } while (Date.now() < end)
  throw new Error(`E2E: не дождались — ${what}; последнее: ${JSON.stringify(last!).slice(0, 400)}`)
}

/** «Контроллер домена»: слушает порт, пока его не закроют; соединения сразу закрывает. */
function dc(port = 0): Promise<{ port: number; close: () => Promise<void> }> {
  return new Promise((ok) => {
    const sockets = new Set<net.Socket>()
    const server = net.createServer((s) => {
      sockets.add(s)
      s.on('close', () => sockets.delete(s))
      s.end()
    })
    server.listen(port, '127.0.0.1', () =>
      ok({
        port: (server.address() as net.AddressInfo).port,
        close: () =>
          new Promise<void>((done) => {
            for (const s of sockets) s.destroy()
            server.close(() => done())
          }),
      }),
    )
  })
}

test('VPN: без сети запросы не уходят, обрыв посреди ответа останавливает ход, сеть вернулась — работает', { timeout: 240_000 }, async () => {
  const llm = await startFakeLlm()
  let server = await dc()
  const port = server.port
  const dir = mkdtempSync(join(tmpdir(), 'efpat-e2e-vpn-'))
  const data = join(dir, 'data')
  const claude = join(dir, 'claude')
  const ws = join(dir, 'ws')
  for (const d of [join(data, 'config'), join(claude, 'projects'), ws]) mkdirSync(d, { recursive: true })
  assertSafe(data, claude, ws)
  writeFileSync(join(data, 'config', 'settings.json'), JSON.stringify({ version: 1, vpn: { required: true, host: '127.0.0.1', port, intervalSec: 60 } }))

  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE' && !k.startsWith('VSCODE_') && k !== 'EFPAT_LANG') env[k] = v
  Object.assign(env, { EFPAT_DATA_DIR: data, EFPAT_CLAUDE_DIR: claude, CLAUDE_CONFIG_DIR: claude, EFPAT_NO_THROTTLE: '1', EFPAT_NO_OS_NOTICE: '1' })

  let app: ElectronApplication | undefined
  try {
    app = await _electron.launch({ executablePath: join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'), args: [join(ROOT, 'packages', 'app'), ws], env, timeout: 60_000 })
    const win: Page = await app.firstWindow()
    await win.waitForSelector('.activitybar', { timeout: 60_000 })
    const vpnItem = () => win.locator('.statusbar .status-item', { hasText: /VPN/ }).first().innerText().catch(() => '')
    const check = () => win.evaluate(() => (window as any).__efpatDebug.run('vpn.check'))
    await until('значок VPN: есть сеть', vpnItem, (s) => /VPN/.test(s) && !/нет VPN/.test(s))

    const invoke = (channel: string, req: unknown) =>
      win.evaluate(
        async ([c, r]) => {
          const res = await (window as any).efpat.invoke(c, r)
          if (!res.ok) throw Object.assign(new Error(res.error.message), { code: res.error.code })
          return res.value
        },
        [channel, req] as const,
      )
    const acc = (await invoke('accounts.add', { provider: 'local-openai', label: 'E2E local', baseUrl: `${llm.url}/v1`, model: 'fake-small' })) as { id: string }
    await win.evaluate(
      ([accountId, cwd]) => (window as any).__efpatDebug.open('chat', { chatId: 'e2e-vpn', provider: 'local-openai', accountId, cwd, model: 'fake-small' }),
      [acc.id, ws] as const,
    )
    const input = win.locator('.chat .composer-input:visible').first()
    await input.waitFor({ timeout: 30_000 })

    // 1) сеть есть — чат отвечает
    await input.fill('Привет')
    await input.press('Enter')
    await win.locator('.chat-feed', { hasText: 'Эхо: Привет' }).waitFor({ timeout: 30_000 })

    // 2) сеть пропала посреди ответа: ход остановлен, предупреждение в чате и в окне, значок «нет VPN»
    llm.replies.push({ text: Array.from({ length: 40 }, (_, i) => `кусок${i}`).join(' '), chunkDelayMs: 400 })
    await input.fill('Долгий ответ')
    await input.press('Enter')
    await win.locator('.chat-feed', { hasText: 'кусок1' }).waitFor({ timeout: 30_000 })
    await server.close()
    await check()
    await until('значок «нет VPN»', vpnItem, (s) => /нет VPN/.test(s))
    await win.locator('.chat-feed', { hasText: 'VPN отключился' }).waitFor({ timeout: 15_000 })
    await win.locator('.toast-text', { hasText: 'VPN отключился' }).first().waitFor({ timeout: 15_000 })
    const feed = await win.locator('.chat-feed').innerText()
    assert.ok(!feed.includes('кусок39'), 'ответ не дописан до конца')

    // 3) без сети новое сообщение не уходит, текст остаётся в поле ввода
    const sent = llm.bodies.length
    await input.fill('Без сети')
    await input.press('Enter')
    await win.locator('text=VPN не подключён').first().waitFor({ timeout: 15_000 })
    await new Promise((r) => setTimeout(r, 1000))
    assert.equal(llm.bodies.length, sent, 'в модель ничего не ушло')
    // и проверка аккаунта — тоже
    const checkErr = await win.evaluate((id) => (window as any).__efpatDebug.engineCall('account.check', { id }).then(() => 'ok', (e: Error) => e.message), acc.id)
    assert.match(String(checkErr), /VPN не подключён/)

    // 4) сеть вернулась: значок «VPN», сообщение уходит
    server = await dc(port)
    await check()
    await until('значок VPN снова', vpnItem, (s) => !/нет VPN/.test(s) && /VPN/.test(s))
    await win.locator('.toast-text', { hasText: 'VPN подключён' }).first().waitFor({ timeout: 15_000 })
    await input.fill('Снова')
    await input.press('Enter')
    await win.locator('.chat-feed', { hasText: 'Эхо: Снова' }).waitFor({ timeout: 30_000 })

    // 5) Настройки → «VPN»: галочка, адрес, состояние
    await win.evaluate(() => (window as any).__efpatDebug.open('settings', {}))
    await win.locator('.settings-section-head', { hasText: /^VPN$/ }).click()
    await win.locator('.vpn-state .vpn-up', { hasText: 'Внутренняя сеть есть' }).waitFor({ timeout: 15_000 })
    // выключили проверку — значка нет
    await win.locator('.setting-row', { hasText: 'Работать только при подключённом VPN' }).locator('input[type=checkbox]').uncheck()
    await until('значок убран', () => win.locator('.statusbar .status-item', { hasText: /VPN/ }).count(), (n) => n === 0)
  } finally {
    await app?.close().catch(() => undefined)
    await server.close().catch(() => undefined)
    await llm.close()
    removeTmp(dir)
  }
})

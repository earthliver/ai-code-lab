// Модули (Настройки → «Модули»): «Спросить ИИ о выделенном», «Строка лимитов» и «Статистика» выключаются и
// включаются на ходу. Раздела «Агенты» в этой сборке нет: ни значка, ни утилиты, ни кнопки «Jira». Всё во временной папке.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright'
import { removeTmp } from './tmp'
import { ELECTRON } from './electronPath'

const ROOT = resolve(import.meta.dirname, '..')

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

function setup(prefix: string) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  const data = join(dir, 'data')
  const claude = join(dir, 'claude')
  const ws = join(dir, 'ws')
  for (const d of [data, join(data, 'config'), claude, ws]) mkdirSync(d, { recursive: true })
  assertSafe(data, claude, ws)
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE' && !k.startsWith('VSCODE_') && k !== 'EFPAT_LANG') env[k] = v
  Object.assign(env, { EFPAT_DATA_DIR: data, EFPAT_CLAUDE_DIR: claude, CLAUDE_CONFIG_DIR: claude, EFPAT_NO_THROTTLE: '1', EFPAT_NO_OS_NOTICE: '1' })
  return { dir, data, ws, env }
}

const launch = (env: Record<string, string>, ws: string) =>
  _electron.launch({ executablePath: ELECTRON, args: [join(ROOT, 'packages', 'app'), ws], env, timeout: 60_000 })

const activeModules = (win: Page) => win.evaluate(() => (window as any).__efpatDebug.modules() as string[])
const statusText = (win: Page) => win.locator('.statusbar .status-right').innerText()

test('модули на ходу: «Спросить ИИ», «Строка лимитов» и «Статистика» выключаются и включаются', { timeout: 180_000 }, async () => {
  const { dir, ws, env } = setup('efpat-e2e-modules-')
  let app: ElectronApplication | undefined
  try {
    app = await launch(env, ws)
    const win = await app.firstWindow()
    await win.waitForSelector('.activitybar', { timeout: 60_000 })
    await until('модули включены', () => activeModules(win), (m) => ['statusLine', 'selection', 'stats'].every((id) => m.includes(id)))
    await until('строка лимитов на месте', () => statusText(win), (s) => /Лимиты/.test(s))

    // карточки модулей
    await win.evaluate(() => (window as any).__efpatDebug.open('settings', {}))
    await win.locator('.settings-section-head', { hasText: /^Модули$/ }).click()
    for (const id of ['statusLine', 'selection', 'stats']) await win.locator(`.module-card[data-module="${id}"]`).waitFor({ timeout: 10_000 })
    const toggle = (id: string) => win.locator(`.module-card[data-module="${id}"] .module-toggle input`)

    // «Спросить ИИ»: выключить — нет ни команды, ни раздела настроек; включить — вернулись
    await toggle('selection').uncheck()
    await until('selection снят', () => activeModules(win), (m) => !m.includes('selection'))
    assert.equal(await win.locator('.settings-section-head', { hasText: /^Спросить ИИ о выделенном$/ }).count(), 0, 'раздела настроек модуля нет')
    assert.equal(await win.evaluate(() => (window as any).__efpatDebug.command('ai.askSelection')), false, 'команды Ctrl+I нет')
    await toggle('selection').check()
    await until('selection вернулся', () => activeModules(win), (m) => m.includes('selection'))
    assert.equal(await win.evaluate(() => (window as any).__efpatDebug.command('ai.askSelection')), true)
    await win.locator('.settings-section-head', { hasText: /^Спросить ИИ о выделенном$/ }).waitFor({ timeout: 10_000 })

    // «Строка лимитов»: выключить — элементы строки пропали; включить — вернулись
    await toggle('statusLine').uncheck()
    await until('строка лимитов убрана', () => statusText(win), (s) => !/Лимиты/.test(s))
    await toggle('statusLine').check()
    await until('строка лимитов вернулась', () => statusText(win), (s) => /Лимиты/.test(s))

    // «Статистика»: выключить — нет команды (и пункта меню шестерёнки); включить — вернулась
    assert.equal(await win.evaluate(() => (window as any).__efpatDebug.command('stats.open')), true)
    await toggle('stats').uncheck()
    await until('статистика снята', () => win.evaluate(() => (window as any).__efpatDebug.command('stats.open') as boolean), (v) => v === false)
    await toggle('stats').check()
    await until('статистика вернулась', () => win.evaluate(() => (window as any).__efpatDebug.command('stats.open') as boolean), (v) => v === true)

  } finally {
    await app?.close().catch(() => undefined)
    removeTmp(dir)
  }
})

test('«Агентов» в сборке нет: ни значка, ни утилиты lab-host, ни кнопки «Jira» в чате', { timeout: 180_000 }, async () => {
  const { dir, ws, env } = setup('efpat-e2e-nolab-')
  let app: ElectronApplication | undefined
  try {
    app = await launch(env, ws)
    const win = await app.firstWindow()
    await win.waitForSelector('.activitybar', { timeout: 60_000 })
    await until('модули окна', () => activeModules(win), (m) => m.includes('statusLine'))
    assert.ok(!(await activeModules(win)).includes('lab'), 'модуля «Агенты» нет')
    assert.equal(await win.locator('.activity-item[title="Агенты"]').count(), 0, 'значка раздела нет')
    // утилиты lab-host нет: среди процессов приложения её нет
    await new Promise((r) => setTimeout(r, 1500))
    const names = await app.evaluate(({ app: a }) => a.getAppMetrics().map((m) => `${m.name ?? ''} ${m.serviceName ?? ''}`.trim()))
    // имя утилиты — «AI Code Lab <утилита>» (main/utility.ts)
    const utils = names.map((n) => /AI Code Lab (\w+)/.exec(n)?.[1]).filter(Boolean)
    assert.ok(!utils.includes('lab'), `утилиты: ${utils.join(', ')}`)
    assert.ok(utils.includes('engine'), 'а движок работает')
    // чат: кнопки «Jira» в шапке нет
    await win.evaluate((cwd) => (window as any).__efpatDebug.open('chat', { chatId: 'e2e-nolab', provider: 'anthropic-api', accountId: 'none', cwd, surface: 'chat' }), ws)
    await win.locator('.chat').last().waitFor({ timeout: 15_000 })
    assert.equal(await win.locator('.chat .chip-btn', { hasText: 'Jira' }).count(), 0)
  } finally {
    await app?.close().catch(() => undefined)
    removeTmp(dir)
  }
})

// Кнопки поля ввода чата: вкладка настройки (по умолчанию Handoff и Compact, свои кнопки, предел 4, значок из сетки),
// кнопки в чате по ключу API (скилы там не показываются; запрос через окно; действие приложения), «Восстановить по
// умолчанию»; команды Remote Control в палитре. Сети нет, всё во временной папке.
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

test('кнопки поля ввода: настройка, кнопки в чате, восстановление по умолчанию', { timeout: 180_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'efpat-e2e-qb-'))
  const data = join(dir, 'data')
  const claude = join(dir, 'claude')
  const ws = join(dir, 'ws')
  for (const d of [data, claude, ws]) mkdirSync(d, { recursive: true })
  assertSafe(data, claude, ws)

  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE' && !k.startsWith('VSCODE_')) env[k] = v
  Object.assign(env, { EFPAT_DATA_DIR: data, EFPAT_CLAUDE_DIR: claude, CLAUDE_CONFIG_DIR: claude, EFPAT_NO_THROTTLE: '1', EFPAT_NO_OS_NOTICE: '1' })

  let app: ElectronApplication | undefined
  try {
    app = await _electron.launch({
      executablePath: ELECTRON,
      args: [join(ROOT, 'packages', 'app'), ws],
      env,
      timeout: 60_000,
    })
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
    const open = (type: string, params: unknown) => win.evaluate(([k, p]) => (window as any).__efpatDebug.open(k, p), [type, params] as const)
    const quick = async () => ((await invoke('settings.get', undefined)) as { quickButtons: { items: any[] | null } }).quickButtons.items

    // 1) «Настройки» → «Чат» → «Настроить кнопки…» → вкладка: по умолчанию Handoff и Compact
    await open('settings', {})
    await win.locator('.settings-section-head', { hasText: /^Чат$/ }).click()
    await win.locator('.settings-section-body .btn', { hasText: 'Настроить кнопки…' }).click()
    const qb = win.locator('.quick-buttons-editor')
    await qb.waitFor({ timeout: 15_000 })
    assert.deepEqual(
      await qb.locator('.qb-card .qb-label').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value)),
      ['Handoff', 'Compact'],
    )
    assert.equal(await qb.locator('.qb-preview-row .ctx-pie').count(), 1, 'у Compact — пирог')

    // 2) своя кнопка: запрос через окно со значком «ракета»; вторая — действие приложения сразу
    await qb.locator('.qb-add').click()
    let card = qb.locator('.qb-card').nth(2)
    await card.locator('.qb-label').fill('Дальше')
    await card.locator('.qb-icon-pick').click()
    assert.equal(await card.locator('.qb-icons .qb-icon').count(), 100, '100 значков')
    await card.locator('.qb-icon[data-icon="rocket"]').click()
    await card.locator('.qb-text').fill('Продолжай с того места, где остановился.')
    await card.locator('label.toolbar-check', { hasText: 'Через окно' }).locator('input').check()
    await qb.locator('.qb-add').click()
    card = qb.locator('.qb-card').nth(3)
    await card.locator('.qb-label').fill('Кнопки')
    await card.locator('label.toolbar-check', { hasText: 'Действие приложения' }).locator('input').check()
    await card.locator('select.qb-app').selectOption('workbench.openSettings')
    assert.ok(await qb.locator('.qb-add').isDisabled(), 'не больше 4')
    await qb.locator('.pe-toolbar .btn', { hasText: /^Сохранить$/ }).click()
    const saved = await until('кнопки сохранены', quick, (v) => Array.isArray(v) && v.length === 4)
    assert.deepEqual(
      saved!.map((b) => [b.label, b.icon, b.action, b.mode]),
      [
        ['Handoff', 'hand', 'command', 'ask'],
        ['Compact', 'pie', 'command', 'ask'],
        ['Дальше', 'rocket', 'prompt', 'ask'],
        ['Кнопки', 'sparkle', 'app', 'instant'],
      ],
    )
    assert.equal(saved![3].appCommand, 'workbench.openSettings')
    assert.equal(saved![2].command, undefined, 'поля чужого действия не сохраняются')

    // 3) чат по ключу API: скилов нет — Handoff и Compact не видны; свои — видны
    const acc = (await invoke('accounts.add', { provider: 'anthropic-api', label: 'E2E API', model: 'fake-small' })) as { id: string }
    await invoke('accounts.setKey', { id: acc.id, key: 'sk-ant-e2e-0123456789abcdef' })
    await open('chat', { chatId: 'e2e-qb-chat', provider: 'anthropic-api', accountId: acc.id, cwd: ws, model: 'fake-small', title: 'Чат кнопок' })
    // ряд кнопок виден, когда курсор в поле (свёрнутое поле — без него)
    await win.locator('.chat .composer-input:visible').first().click({ timeout: 30_000 })
    const bar = win.locator('.chat .composer-bar:visible').first()
    await bar.waitFor({ timeout: 30_000 })
    await bar.locator('.composer-quick', { hasText: 'Дальше' }).waitFor({ timeout: 10_000 })
    assert.equal(await bar.locator('.composer-handoff').count(), 0)
    assert.equal(await bar.locator('.composer-compact').count(), 0)
    // запрос через окно: текст можно поправить, «Отмена» — ничего не уходит
    await bar.locator('.composer-quick', { hasText: 'Дальше' }).click()
    const dlg = win.locator('.dialog')
    await dlg.waitFor({ timeout: 10_000 })
    // текст окна ставится эффектом после первой отрисовки — ждём его, а не читаем сразу
    assert.equal(await until('текст запроса в окне', () => dlg.locator('textarea').inputValue(), (v) => v !== ''), 'Продолжай с того места, где остановился.')
    await dlg.locator('.dialog-buttons .btn', { hasText: 'Отмена' }).click()
    // действие приложения сразу: открывает «Настройки»
    await bar.locator('.composer-quick', { hasText: 'Кнопки' }).click()
    await win.locator('.settings-editor').first().waitFor({ timeout: 10_000 })

    // 4) «Восстановить по умолчанию» → снова Handoff и Compact
    await open('quick-buttons', {})
    await qb.locator('.pe-toolbar .btn', { hasText: 'Восстановить по умолчанию' }).click()
    await win.locator('.dialog .dialog-buttons .btn', { hasText: 'Восстановить' }).click()
    await until('кнопки по умолчанию', quick, (v) => v === null)
    await until('в редакторе снова две', () => qb.locator('.qb-card').count(), (n) => n === 2)

    // 5) Remote Control — в палитре команд обе команды (запуск требует входа по подписке, здесь не проверяется)
    await win.keyboard.press('ControlOrMeta+Shift+P')
    await win.locator('.qi-input').fill('>Remote Control')
    await win.locator('.qi-row', { hasText: 'сервер в папке' }).waitFor({ timeout: 10_000 })
    await win.locator('.qi-row', { hasText: 'продолжить этот чат с телефона' }).waitFor({ timeout: 10_000 })
    await win.keyboard.press('Escape')
  } finally {
    await app?.close().catch(() => undefined)
    assertSafe(dir)
    removeTmp(dir)
  }
})

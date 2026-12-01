// Окно на английском (EFPAT_LANG=en, настроек ещё нет): обход панелей и вкладок — в видимом тексте, подсказках
// (title / aria-label / placeholder) и палитре команд нет кириллицы. Данные — только английские, во временной папке,
// поэтому любая кириллица на экране — непереведённая строка интерфейса.
//   npm run e2e
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { removeTmp } from './tmp'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright'
import { FAKE_GITLAB, FAKE_GITLAB_TOKEN, startFakeGitLab } from '../packages/git/src/forge/testing'
import { ELECTRON } from './electronPath'

const ROOT = resolve(import.meta.dirname, '..')
const CYR = /[А-Яа-яЁё]/
// нарочно на двух языках: команду выбора языка должен найти и тот, кто не читает текущий;
// названия языков в списке — каждое на своём языке
const BILINGUAL = /Interface language|^Русский$/

function assertSafe(...paths: string[]): void {
  const tmp = realpathSync(tmpdir()).toLowerCase()
  for (const p of paths) if (!realpathSync(p).toLowerCase().startsWith(tmp)) throw new Error(`E2E: path outside the temp folder — ${p}`)
}

/** Видимые строки окна: текст и подсказки; кириллические — с местом, где нашлись. */
async function cyrillicOnScreen(win: Page, where: string): Promise<string[]> {
  const found: string[] = await win.evaluate(() => {
    const out: string[] = []
    const re = /[А-Яа-яЁё]/
    for (const line of document.body.innerText.split('\n')) if (re.test(line)) out.push(line.trim())
    for (const el of document.querySelectorAll('[title],[aria-label],[placeholder]'))
      for (const a of ['title', 'aria-label', 'placeholder']) {
        const v = el.getAttribute(a)
        if (v && re.test(v)) out.push(`${a}="${v}"`)
      }
    return out
  })
  return found.filter((s) => CYR.test(s) && !BILINGUAL.test(s.trim())).map((s) => `${where}: ${s.slice(0, 140)}`)
}

test('окно на английском: без кириллицы в панелях, вкладках и палитре команд', { timeout: 180_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'efpat-e2e-en-'))
  const claude = join(dir, 'claude')
  const data = join(dir, 'data')
  const ws = join(dir, 'ws')
  for (const d of [join(claude, 'projects'), data, ws]) mkdirSync(d, { recursive: true })
  assertSafe(claude, data, ws)
  writeFileSync(join(ws, 'README.md'), '# E2E heading\n\nSome **preview** text.\n')
  writeFileSync(join(ws, 'notes.txt'), 'plain text\n')
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: ws })
  // внешний Git-сервер: подделка GitLab (данные по-английски), удалённый — на её ssh-хост
  const gl = await startFakeGitLab({ sshHost: 'gitlab.e2e.test' })
  execFileSync('git', ['remote', 'add', 'origin', `git@gitlab.e2e.test:${FAKE_GITLAB.project}.git`], { cwd: ws })

  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE' && !k.startsWith('VSCODE_')) env[k] = v
  Object.assign(env, { EFPAT_DATA_DIR: data, EFPAT_CLAUDE_DIR: claude, CLAUDE_CONFIG_DIR: claude, EFPAT_NO_THROTTLE: '1', EFPAT_LANG: 'en', EFPAT_E2E_FORGE: '1' })

  let app: ElectronApplication | undefined
  const bad: string[] = []
  try {
    app = await _electron.launch({
      executablePath: ELECTRON,
      args: [join(ROOT, 'packages', 'app'), ws],
      env,
      timeout: 60_000,
    })
    const win: Page = await app.firstWindow()
    await win.waitForSelector('.activitybar', { timeout: 60_000 })
    assert.equal(await win.evaluate(() => document.documentElement.lang), 'en', 'язык документа')
    const settle = () => win.waitForTimeout(700)
    await settle()
    bad.push(...(await cyrillicOnScreen(win, 'start')))

    // боковые панели — по очереди все значки панели действий
    const items = win.locator('.activitybar .activity-item')
    for (let i = 0; i < (await items.count()); i++) {
      const item = items.nth(i)
      const name = (await item.getAttribute('title')) ?? `#${i}`
      await item.click()
      await settle()
      bad.push(...(await cyrillicOnScreen(win, `view ${name}`)))
      // шестерёнка открывает меню — закрыть, иначе оно заслонит следующие щелчки
      if ((await item.getAttribute('aria-haspopup')) === 'menu') {
        await win.keyboard.press('Escape')
        await settle()
      }
    }

    // шестерёнка → «Accounts and Subscriptions» → вкладка аккаунтов
    await win.locator('.activitybar .activity-manage').click()
    await win.locator('.context-menu .menu-item', { hasText: 'Accounts' }).click()
    await win.locator('.ed-tab-title', { hasText: 'Accounts' }).first().waitFor({ timeout: 15_000 })

    // вкладки без входных данных
    // руководство и «Что нового» — Markdown на языке окна со снимками своего языка
    for (const kind of ['welcome', 'about', 'guide', 'whats-new', 'settings', 'accounts', 'keybindings', 'skills', 'search', 'selection-prompts', 'quick-buttons', 'stats']) {
      await win.evaluate((k) => (window as any).__efpatDebug.open(k, {}), kind)
      await settle()
      bad.push(...(await cyrillicOnScreen(win, `editor ${kind}`)))
      // настройки открываются свёрнутыми: развернуть все разделы и проверить ещё раз
      if (kind === 'settings') {
        await win.locator('.settings-head .btn', { hasText: 'Expand All' }).click()
        await settle()
        bad.push(...(await cyrillicOnScreen(win, 'editor settings: all sections')))
      }
    }
    await win.evaluate((p) => (window as any).__efpatDebug.open('md-preview', { path: p }), join(ws, 'README.md'))
    await win.locator('.markdown-body h1', { hasText: 'E2E heading' }).waitFor({ timeout: 30_000 })
    bad.push(...(await cyrillicOnScreen(win, 'editor md-preview')))

    // внешний Git-сервер: подключение, вкладки проекта (все внутренние вкладки) и запроса на слияние
    const conn = await win.evaluate(
      async ([url, token]) => {
        const res = await (window as any).efpat.invoke('forge.connections.save', { kind: 'gitlab', baseUrl: url, token })
        if (!res.ok) throw new Error(res.error.message)
        return res.value.id as string
      },
      [gl.url, FAKE_GITLAB_TOKEN] as const,
    )
    await win.evaluate(([c, p]) => (window as any).__efpatDebug.open('forge-project', { conn: c, project: p }), [conn, FAKE_GITLAB.project] as const)
    await win.locator('.forge-editor .forge-row', { hasText: 'Add export button' }).waitFor({ timeout: 30_000 })
    for (const tab of ['Files', 'Merge requests', 'Branches', 'Commits', 'Pipelines']) {
      await win.locator('.forge-editor .ui-tab', { hasText: tab }).click()
      await settle()
      bad.push(...(await cyrillicOnScreen(win, `forge project: ${tab}`)))
    }
    // файл с сервера: вкладка только для чтения (markdown — просмотром)
    await win.locator('.forge-editor .ui-tab', { hasText: 'Files' }).click()
    await win.locator('.forge-tree .forge-row', { hasText: 'README.md' }).click()
    await win.locator('.file-editor .forge-md', { hasText: 'Demo project' }).waitFor({ timeout: 15_000 })
    bad.push(...(await cyrillicOnScreen(win, 'forge file')))
    await win.evaluate(([c, p]) => (window as any).__efpatDebug.open('forge-mr', { conn: c, project: p, number: 3 }), [conn, FAKE_GITLAB.project] as const)
    await win.locator('.forge-merge', { hasText: 'Can be merged' }).waitFor({ timeout: 30_000 })
    for (const tab of ['Discussion', 'Files', 'Pipelines']) {
      await win.locator('.forge-editor .ui-tab', { hasText: tab }).last().click()
      await settle()
      bad.push(...(await cyrillicOnScreen(win, `forge mr: ${tab}`)))
    }
    await win.locator('.activitybar .activity-item[title*="Git"]').click()
    await settle()
    bad.push(...(await cyrillicOnScreen(win, 'git: external badge')))
    await win.evaluate(() => (window as any).__efpatDebug.open('accounts', {}))
    await win.locator('.forge-card', { hasText: 'E2E User' }).waitFor({ timeout: 15_000 })
    bad.push(...(await cyrillicOnScreen(win, 'accounts: git servers')))

    // палитра команд: видимая часть списка
    await win.keyboard.press('ControlOrMeta+Shift+P')
    await settle()
    bad.push(...(await cyrillicOnScreen(win, 'command palette')))
    await win.keyboard.press('Escape')

    const unique = [...new Set(bad)]
    assert.deepEqual(unique, [], `непереведённые строки на экране (${unique.length})`)
  } finally {
    await app?.close().catch(() => undefined)
    await gl.close()
    assertSafe(dir)
    removeTmp(dir)
  }
})

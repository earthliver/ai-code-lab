// Панель «Git»: быстрый поиск, порядок (с изменениями сверху, по последнему изменению, по названию, по источнику) и
// фильтр (источник, давность) списка репозиториев. Четыре репозитория во временной папке: два локальных, на
// gitlab.example.com и на github.com (только адрес удалённого, сеть не нужна), с разными датами коммитов.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright'
import { removeTmp } from './tmp'
import { ELECTRON } from './electronPath'

const ROOT = resolve(import.meta.dirname, '..')
const DAY = 86_400_000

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

/** Репозиторий с одним коммитом на заданную дату и (по желанию) удалённым на сервере. */
function makeRepo(ws: string, name: string, at: number, remote?: string): string {
  const dir = join(ws, name)
  mkdirSync(dir, { recursive: true })
  const git = (...args: string[]) => {
    const date = new Date(at).toISOString()
    execFileSync('git', args, { cwd: dir, env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } })
  }
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'E2E')
  git('config', 'user.email', 'e2e@example.invalid')
  git('config', 'commit.gpgsign', 'false')
  writeFileSync(join(dir, 'README.md'), `# ${name}\n`)
  git('add', '-A')
  git('commit', '-q', '-m', 'Начало')
  if (remote) git('remote', 'add', 'origin', remote)
  return dir
}

test('панель Git: быстрый поиск, порядок и фильтр списка репозиториев', { timeout: 180_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'efpat-e2e-gitf-'))
  const data = join(dir, 'data')
  const claude = join(dir, 'claude')
  const ws = join(dir, 'ws')
  for (const d of [data, claude, ws]) mkdirSync(d, { recursive: true })
  assertSafe(data, claude, ws)
  const now = Date.now()
  makeRepo(ws, 'alpha', Date.parse('2020-01-02T03:04:05Z'))
  const beta = makeRepo(ws, 'beta', now - DAY, 'git@gitlab.example.com:team/beta.git')
  makeRepo(ws, 'gamma', now - 5 * DAY, 'https://github.com/team/gamma.git')
  makeRepo(ws, 'delta', now - 40 * DAY)
  // у beta — незакоммиченная правка (свежее коммита)
  writeFileSync(join(beta, 'notes.md'), 'черновик\n')

  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE' && !k.startsWith('VSCODE_') && k !== 'EFPAT_LANG') env[k] = v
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
    await win.locator('.activity-item[title*="Git"]').first().click()
    const heads = () => win.locator('.git-repos .git-repo-name').allTextContents()
    const count = () => win.locator('.git-view > .view-actions').first().innerText()
    await until('четыре репозитория с датами', () => win.evaluate(() => (window as any).__efpatDebug.git.getState().repos.map((r: any) => !!r.status?.lastCommitAt)), (v: boolean[]) => v.length === 4 && v.every(Boolean), 30_000)

    // по умолчанию — как было: с изменениями сверху, затем по имени
    assert.deepEqual(await heads(), ['beta', 'alpha', 'delta', 'gamma'])
    assert.match(await count(), /Репозиториев: 4/)

    // быстрый поиск: имя, сервер; Esc очищает
    const search = win.locator('.git-filter input')
    await search.fill('gam')
    await until('поиск «gam»', heads, (h) => h.join() === 'gamma')
    assert.match(await count(), /Показано 1 из 4/)
    await search.fill('gitlab.example')
    await until('поиск по серверу', heads, (h) => h.join() === 'beta')
    await search.press('Escape')
    await until('поиск очищен', heads, (h) => h.length === 4)

    const pick = async (button: number, label: string) => {
      await win.locator('.git-filter > .icon-btn').nth(button).click()
      await win.locator('.context-menu .menu-item', { hasText: label }).first().click()
    }
    // порядок
    await pick(0, 'По названию')
    await until('по названию', heads, (h) => h.join() === 'alpha,beta,delta,gamma')
    await pick(0, 'По последнему изменению')
    await until('по последнему изменению', heads, (h) => h.join() === 'beta,gamma,delta,alpha')
    assert.equal(await win.locator('.git-repos .git-when').count(), 4, 'у каждого — когда менялся')
    await pick(0, 'По источнику')
    await until('по источнику', heads, (h) => h.join() === 'alpha,delta,gamma,beta')
    assert.deepEqual(await win.locator('.git-source-head').allInnerTexts().then((l) => l.map((s) => s.replace(/\s+/g, ' ').trim())), ['ЛОКАЛЬНЫЕ (БЕЗ СЕРВЕРА) · 2', 'GITHUB.COM · 1', 'GITLAB.EXAMPLE.COM · 1'])

    // фильтр: источник, давность; порядок и фильтр запоминаются в раскладке рабочей области
    await pick(1, 'gitlab.example.com')
    await until('только gitlab.example.com', heads, (h) => h.join() === 'beta')
    await pick(1, 'Все источники')
    await pick(1, 'Изменённые за 7 дней')
    await until('за 7 дней (порядок — по источнику)', heads, (h) => h.join() === 'gamma,beta')
    await pick(1, 'Только с незакоммиченными')
    await until('с незакоммиченными', heads, (h) => h.join() === 'beta')
    assert.ok(await win.locator('.git-filter > .icon-btn.on').count() === 2, 'кнопки порядка и фильтра подсвечены')
    const saved = await win.evaluate(() => (window as any).__efpatDebug.layout.getState().snapshot().gitFilter)
    assert.deepEqual(saved, { sort: 'source', source: '', period: 'dirty' }, 'в сохраняемой раскладке')
    await pick(1, 'Сбросить фильтр')
    await until('фильтр сброшен', heads, (h) => h.length === 4)

    // ничего не найдено — сброс одной ссылкой
    await search.fill('нет такого')
    await win.locator('.git-repos', { hasText: 'Ничего не найдено' }).waitFor({ timeout: 5_000 })
    await win.locator('.git-repos .link-inline', { hasText: 'Сбросить поиск и фильтр' }).click()
    await until('после сброса', heads, (h) => h.length === 4)
    if (process.env.E2E_SHOT) {
      await pick(0, 'По последнему изменению')
      await win.locator('.sidebar').first().screenshot({ path: process.env.E2E_SHOT })    }
  } finally {
    await app?.close().catch(() => undefined)
    removeTmp(dir)
  }
})

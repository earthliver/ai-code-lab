// Модуль «Статистика» на фикстурах во временной папке: журнал основного входа Claude (VS Code), журнал доп. аккаунта
// Claude (терминал) и чат Codex с токенами нарастающим итогом. Вкладка открывается щелчком по строке лимитов, числа
// сверяются с прейскурантом, отбор — щелчком по полосе, «Таблицей», щелчок по сессии открывает её.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright'
import { costOf } from '../packages/shared/src/prices'
import { removeTmp } from './tmp'
import { ELECTRON } from './electronPath'

const ROOT = resolve(import.meta.dirname, '..')

function assertSafe(...paths: string[]): void {
  const tmp = realpathSync(tmpdir()).toLowerCase()
  for (const p of paths) if (!realpathSync(p).toLowerCase().startsWith(tmp)) throw new Error(`E2E: путь вне временной папки — ${p}`)
}

async function until<T>(what: string, fn: () => Promise<T>, ok: (v: T) => boolean, ms = 30_000): Promise<T> {
  const end = Date.now() + ms
  let last: T
  do {
    last = await fn()
    if (ok(last)) return last
    await new Promise((r) => setTimeout(r, 250))
  } while (Date.now() < end)
  throw new Error(`E2E: не дождались — ${what}; последнее: ${JSON.stringify(last!).slice(0, 400)}`)
}

const T = Date.now() - 86_400_000 // вчера — внутри «30 дней»
let n = 0
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`

function journal(sid: string, entrypoint: string, cwd: string): string {
  const b = (dt: number) => ({ sessionId: sid, cwd, version: '2.1.290', entrypoint, timestamp: new Date(T + dt * 1000).toISOString() })
  return (
    [
      { type: 'user', uuid: uuid(), message: { role: 'user', content: `Отчёт по ${sid.slice(0, 4)}` }, ...b(1) },
      { type: 'assistant', uuid: uuid(), message: { id: `m1-${sid}`, model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: `tu-${sid}`, name: 'Bash', input: { command: 'ls' } }], usage: { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 10_000, cache_creation_input_tokens: 0 } }, ...b(2) },
      { type: 'user', uuid: uuid(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `tu-${sid}`, content: 'ok', is_error: false }] }, ...b(3) },
      { type: 'assistant', uuid: uuid(), message: { id: `m2-${sid}`, model: 'claude-sonnet-5-5', content: [{ type: 'text', text: 'Готово' }], usage: { input_tokens: 500, output_tokens: 50, cache_read_input_tokens: 0, cache_creation_input_tokens: 2000 } }, ...b(4) },
    ]
      .map((r) => JSON.stringify(r))
      .join('\n') + '\n'
  )
}

test('статистика: щелчок по строке лимитов, числа по прейскуранту, отбор, таблица, переход к сессии', { timeout: 180_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'efpat-e2e-stats-'))
  const data = join(dir, 'data')
  const claude = join(dir, 'claude')
  const ws = join(dir, 'ws')
  const MAIN = '11111111-2222-4333-8444-555555555555'
  const EXTRA = '66666666-7777-4888-8999-aaaaaaaaaaaa'
  const month = new Date(T).toISOString().slice(0, 7)
  for (const d of [data, ws, join(claude, 'projects', 'C--work-demo'), join(data, 'local', 'homes', 'acc-2', 'projects', 'C--work-other'), join(data, 'local', 'transcripts', 'codex-chatgpt', month)])
    mkdirSync(d, { recursive: true })
  assertSafe(data, claude, ws)
  writeFileSync(join(claude, 'projects', 'C--work-demo', `${MAIN}.jsonl`), journal(MAIN, 'claude-vscode', 'C:\\work\\demo'))
  writeFileSync(join(data, 'local', 'homes', 'acc-2', 'projects', 'C--work-other', `${EXTRA}.jsonl`), journal(EXTRA, 'cli', 'C:\\work\\other'))
  const codex = [
    { t: 'meta', v: 1, id: 'thread-e2e', provider: 'codex-chatgpt', accountId: 'codex-x', accountLabel: 'Codex', cwd: 'C:\\work\\demo', createdAt: T },
    { t: 'user', id: 'u1', ts: T + 1000, text: 'Привет' },
    { t: 'assistant', id: 'a1', ts: T + 2000, model: 'gpt-6.2-sol', text: 'Привет', usage: { input: 100, output: 10, cacheRead: 0, cacheWrite: 0 } },
    { t: 'user', id: 'u2', ts: T + 3000, text: 'Ещё' },
    { t: 'assistant', id: 'a2', ts: T + 4000, model: 'gpt-6.2-sol', text: 'Ещё', usage: { input: 150, output: 15, cacheRead: 0, cacheWrite: 0 } },
  ]
  writeFileSync(join(data, 'local', 'transcripts', 'codex-chatgpt', month, 'thread-e2e.jsonl'), codex.map((l) => JSON.stringify(l)).join('\n') + '\n')

  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE' && !k.startsWith('VSCODE_') && k !== 'EFPAT_LANG') env[k] = v
  Object.assign(env, { EFPAT_DATA_DIR: data, EFPAT_CLAUDE_DIR: claude, CLAUDE_CONFIG_DIR: claude, EFPAT_NO_THROTTLE: '1', EFPAT_NO_OS_NOTICE: '1' })

  let app: ElectronApplication | undefined
  try {
    app = await _electron.launch({ executablePath: ELECTRON, args: [join(ROOT, 'packages', 'app'), ws], env, timeout: 60_000 })
    const win: Page = await app.firstWindow()
    await win.waitForSelector('.activitybar', { timeout: 60_000 })
    const hc = (method: string, params: unknown) => win.evaluate(([m, p]) => (window as any).__efpatDebug.historyCall(m, p), [method, params] as const)
    await until('три сессии в индексе', () => hc('sessions.list', { limit: 50 }), (r: any) => (r?.sessions ?? []).length >= 3, 60_000)

    // числа: стоимость — по прейскуранту на каждый ответ, Codex — без оценки и разностями
    const now = Date.now()
    const stats: any = await hc('stats.query', { from: now - 7 * 86_400_000, to: now + 60_000, bucket: 'day', tzOffsetMin: 0 })
    const opus = costOf('claude-opus-5-5', { input: 1000, output: 100, cacheRead: 10_000, cacheWrite: 0 })!
    const sonnet = costOf('claude-sonnet-5-5', { input: 500, output: 50, cacheRead: 0, cacheWrite: 2000 })!
    assert.ok(Math.abs(stats.totals.costUsd - 2 * (opus + sonnet)) < 1e-6, String(stats.totals.costUsd))
    assert.equal(stats.totals.unpricedTokens, 165)
    assert.equal(stats.totals.prompts, 4)
    assert.deepEqual(stats.byAccount.map((r: any) => r.key).sort(), ['acc-2', 'claude-main', 'codex-x'])

    // щелчок по строке лимитов (нет вкладки чата — лимиты Claude) открывает «Статистику»
    await win.locator('.statusbar .status-right .status-item', { hasText: 'Лимиты' }).first().click()
    const tab = win.locator('.stats-editor')
    await tab.waitFor({ timeout: 15_000 })
    await until('итоги на плитках', () => tab.locator('.st-kpi-value').allInnerTexts(), (v) => v.length >= 3 && v[2] === '4')
    assert.match(await tab.innerText(), /3 сессии/)
    // источники: Claude Code из VS Code и терминала (доп. аккаунт) и Codex; модели — с «Claude»
    const sources = await tab.locator('.st-card', { hasText: 'Источники' }).innerText()
    for (const s of ['Claude Code — VS Code', 'Claude Code — терминал', 'Codex']) assert.ok(sources.includes(s), JSON.stringify(sources))
    const models = await tab.locator('.st-card', { hasText: 'Модели' }).first().innerText()
    for (const m of ['Claude Opus 5.5', 'Claude Sonnet 5.5']) assert.ok(models.includes(m), JSON.stringify(models))

    // щелчок по строке лимитов с вкладки Codex, потом с вкладки Claude: отбор заменяется, а не копится
    await win.evaluate(() => (window as any).__efpatDebug.run('stats.open', { provider: 'codex-chatgpt' }))
    await tab.locator('.st-filter', { hasText: 'Codex' }).waitFor({ timeout: 10_000 })
    await until('отбор Codex со строки', () => tab.locator('.st-kpi-value').allInnerTexts(), (v) => v[2] === '2')
    await win.evaluate(() => (window as any).__efpatDebug.run('stats.open', { provider: 'claude-subscription' }))
    await until('с вкладки Claude отбор Codex снят', () => tab.locator('.st-filter').count(), (n) => n === 0)
    await until('снова все', () => tab.locator('.st-kpi-value').allInnerTexts(), (v) => v[2] === '4')

    // отбор щелчком по полосе Codex — только он; снять отбор — снова все
    await tab.locator('.st-card', { hasText: 'Источники' }).locator('.st-hbars li', { hasText: 'Codex' }).click()
    await tab.locator('.st-filter', { hasText: 'Codex' }).waitFor({ timeout: 10_000 })
    await until('отбор Codex', () => tab.locator('.st-kpi-value').allInnerTexts(), (v) => v[2] === '2')
    await tab.locator('.st-filter', { hasText: 'Codex' }).locator('button').click()
    await until('без отбора', () => tab.locator('.st-kpi-value').allInnerTexts(), (v) => v[2] === '4')

    // «Таблицей» у главного графика
    await tab.locator('.st-card').first().locator('.st-card-actions .icon-btn').last().click()
    await tab.locator('.st-card').first().locator('.st-table th', { hasText: 'Период' }).waitFor({ timeout: 10_000 })

    // самые дорогие сессии: Codex без оценки — внизу; щелчок открывает его (аккаунта нет — транскрипт)
    const rows = tab.locator('.st-top tbody tr')
    assert.equal(await rows.count(), 3)
    await rows.last().click()
    await win.locator('.transcript, .chat').first().waitFor({ timeout: 15_000 })

    // «Всё время»: ось — от первого месяца с данными, не с 1970-го; выбор периода переживает перезагрузку окна
    await win.evaluate(() => (window as any).__efpatDebug.open('stats', {}))
    await tab.locator('.st-seg button', { hasText: 'Всё время' }).click()
    await tab.locator('.st-card').first().locator('.st-table th', { hasText: 'Период' }).waitFor({ timeout: 10_000 })
    // таблица сначала ещё со старыми корзинами (шаг уже «месяц», данные — дни), затем перерисовывается — ждём новые
    const periodCells = () => tab.locator('.st-card').first().locator('.st-table tbody tr td:first-child').allInnerTexts()
    const periods = await until('корзины «за всё время»', periodCells, (v) => v.length >= 1 && v.length <= 2)
    assert.ok(!periods.some((p) => p.includes('1970') || p.includes('Invalid')), JSON.stringify(periods))
    await win.reload()
    await win.waitForSelector('.activitybar', { timeout: 60_000 })
    await win.evaluate(() => (window as any).__efpatDebug.open('stats', {}))
    await win.locator('.stats-editor .st-seg button[aria-checked="true"]', { hasText: 'Всё время' }).waitFor({ timeout: 15_000 })
  } finally {
    await app?.close().catch(() => undefined)
    removeTmp(dir)
  }
})

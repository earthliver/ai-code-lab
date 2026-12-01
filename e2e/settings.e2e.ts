// Вкладка «Настройки»: группы разделов, навигация справа и поиск. Проверяется, что навигация идёт в том же порядке,
// что и разделы на вкладке, что поиск оставляет только совпавшие строки (и карточки модулей), что раздел, найденный
// по заголовку, виден целиком, а щелчок в навигации раскрывает раздел и прокручивает к нему. Всё во временной папке.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright'
import { removeTmp } from './tmp'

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
    await new Promise((r) => setTimeout(r, 150))
  } while (Date.now() < end)
  throw new Error(`E2E: не дождались — ${what}; последнее: ${JSON.stringify(last!).slice(0, 400)}`)
}

test('настройки: группы, навигация справа и поиск', { timeout: 120_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'efpat-e2e-settings-'))
  const data = join(dir, 'data')
  const claude = join(dir, 'claude')
  const ws = join(dir, 'ws')
  for (const d of [join(data, 'config'), join(claude, 'projects'), ws]) mkdirSync(d, { recursive: true })
  assertSafe(data, claude, ws)

  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE' && !k.startsWith('VSCODE_') && k !== 'EFPAT_LANG') env[k] = v
  Object.assign(env, { EFPAT_DATA_DIR: data, EFPAT_CLAUDE_DIR: claude, CLAUDE_CONFIG_DIR: claude, EFPAT_NO_THROTTLE: '1', EFPAT_NO_OS_NOTICE: '1' })

  let app: ElectronApplication | undefined
  try {
    app = await _electron.launch({ executablePath: join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'), args: [join(ROOT, 'packages', 'app'), ws], env, timeout: 60_000 })
    const win: Page = await app.firstWindow()
    await win.waitForSelector('.activitybar', { timeout: 60_000 })
    await win.evaluate(() => (window as any).__efpatDebug.open('settings', {}))
    const search = win.locator('.settings-search')
    await search.waitFor({ timeout: 30_000 })

    const texts = (sel: string) => win.locator(sel).evaluateAll((els) => els.filter((e) => (e as HTMLElement).offsetParent !== null).map((e) => (e.textContent ?? '').trim()))

    // 1) навигация справа — те же группы и разделы и в том же порядке, что на вкладке
    const heads = await texts('.settings-section-head')
    assert.ok(heads.length >= 10, `разделы на вкладке: ${heads.join(', ')}`)
    assert.deepEqual(await texts('.settings-nav-row:not(.group)'), heads, 'разделы в навигации идут как на вкладке')
    const groups = await texts('.settings-group-head')
    assert.deepEqual(groups, ['Интерфейс', 'Чат и агенты', 'Модули', 'Сеть и безопасность'])
    assert.deepEqual(await texts('.settings-nav-row.group'), groups, 'группы в навигации — те же')
    assert.equal(await win.locator('.settings-section-body').count(), 0, 'при открытии все разделы свёрнуты')

    // 2) поиск: остаются только строки с запросом в подписи или пояснении, найденное подсвечено
    await search.fill('прокси')
    const rows = await until('строки о прокси', () => texts('.setting-row'), (r) => r.length > 0)
    for (const r of rows) assert.match(r, /прокси/i, `строка без запроса: ${r}`)
    const found = await texts('.settings-section-head')
    assert.ok(found.includes('Сеть'), `раздел «Сеть» найден: ${found.join(', ')}`)
    for (const none of ['Оформление', 'Редактор', 'Терминал', 'Файлы']) assert.ok(!found.includes(none), `раздел без совпадений скрыт: ${none}`)
    assert.deepEqual(await texts('.settings-group-head'), [], 'подписи групп в поиске скрыты')
    const marks = await texts('.setting-row mark')
    assert.ok(marks.length > 0 && marks.every((m) => /^прокси$/i.test(m)), `подсветка: ${marks.join(', ')}`)
    assert.equal(await win.locator('.settings-empty').isVisible(), false)
    // для экранной читалки — сколько нашлось
    await until('объявление результата', () => win.locator('.settings-editor [role=status]').textContent(), (s) => /^Найдено: \d+$/.test(s ?? ''))

    // 3) два слова — оба должны быть в строке
    await search.fill('прокси без')
    assert.deepEqual(await until('строка «Без прокси»', () => texts('.setting-row .setting-label > div:first-child'), (r) => r.length === 1), ['Без прокси'])

    // 4) раздел, найденный по заголовку, виден целиком — и строки, в которых запроса нет
    await search.fill('терминал')
    const term = await until('строки раздела «Терминал»', () => texts('#settings-terminal .setting-row .setting-label > div:first-child'), (r) => r.length >= 2)
    assert.ok(term.includes('Оболочка'), `в разделе «Терминал» видна «Оболочка»: ${term.join(', ')}`)

    // 5) карточка модуля ищется по названию и описанию
    await search.fill('статистика')
    const cards = await until('карточка модуля «Статистика»', () => texts('.settings-hit .module-title'), (r) => r.length > 0)
    assert.ok(cards.some((c) => c.includes('Статистика')), cards.join(', '))

    // 6) ничего не нашлось — сообщение, а не пустая вкладка
    await search.fill('абракадабра-которой-нет')
    await win.locator('.settings-empty').waitFor({ state: 'visible', timeout: 10_000 })
    assert.deepEqual(await texts('.settings-section-head'), [])
    await until('объявление пустого результата', () => win.locator('.settings-editor [role=status]').textContent(), (s) => s === 'Ничего не найдено')

    // 7) Esc очищает поиск: вкладка как была — все разделы на месте и свёрнуты
    await search.press('Escape')
    assert.equal(await search.inputValue(), '')
    assert.deepEqual(await until('разделы после очистки поиска', () => texts('.settings-section-head'), (r) => r.length === heads.length), heads)
    assert.equal(await win.locator('.settings-section-body').count(), 0)

    // 8) щелчок в навигации: раздел раскрыт, вкладка прокручена к нему, строка навигации подсвечена
    await search.fill('прокси')
    await win.locator('.settings-nav-row', { hasText: /^VPN$/ }).click()
    await win.locator('#settings-vpn .settings-section-body').waitFor({ timeout: 10_000 })
    assert.equal(await search.inputValue(), '', 'переход из навигации сбрасывает поиск')
    const inView = () =>
      win.evaluate(() => {
        const box = document.querySelector('.settings-editor')!.getBoundingClientRect()
        const r = document.querySelector('#settings-vpn')!.getBoundingClientRect()
        return r.top >= box.top - 1 && r.top < box.bottom
      })
    await until('раздел VPN на экране', inView, (v) => v)
    await until('подсветка в навигации', () => texts('.settings-nav-row.active'), (r) => r.length === 1 && r[0] === 'VPN')
    // навигация при прокрутке стоит на месте (sticky внутри прокручиваемой вкладки)
    const navOffset = () =>
      win.evaluate(() => {
        const box = document.querySelector('.settings-editor') as HTMLElement
        return { top: Math.round(document.querySelector('.settings-nav')!.getBoundingClientRect().top - box.getBoundingClientRect().top), scroll: box.scrollTop }
      })
    const pinned = await navOffset()
    assert.ok(pinned.scroll > 0, 'вкладка прокручена к разделу VPN')
    assert.ok(Math.abs(pinned.top) <= 1, `навигация у верха вкладки: ${pinned.top}`)

    // 9) щелчок по группе прокручивает к её подписи, разделы при этом не раскрываются
    await win.locator('.settings-nav-row.group', { hasText: /^Интерфейс$/ }).click()
    await until(
      'подпись группы «Интерфейс» на экране',
      () =>
        win.evaluate(() => {
          const box = document.querySelector('.settings-editor')!.getBoundingClientRect()
          const r = document.querySelector('#settings-group-ui')!.getBoundingClientRect()
          return r.top >= box.top - 1 && r.bottom <= box.bottom
        }),
      (v) => v,
    )
    assert.equal(await win.locator('#settings-appearance .settings-section-body').count(), 0)
  } finally {
    await app?.close().catch(() => undefined)
    removeTmp(dir)
  }
})

// Ссылки на файлы в ответах: модель — поддельный сервер (эхо), ответ со ссылками разных видов. Щелчок открывает
// файл во вкладке (относительная ссылка, полный путь, строка в хвосте), документ Office уходит во внешнюю программу
// (shell.openPath в main подменён — на машине ничего не запускается), документ с макросами и кнопка вкладки двоичного
// файла — только после вопроса main, несуществующий файл даёт сообщение; подсказка ссылки — настоящий путь, даже
// если разметка ответа дала свой title; меню правой кнопки — оба способа, «Открыть с помощью…» и показ в проводнике.
// Всё во временной папке.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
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

test('ссылки на файлы в ответах: вкладка, внешняя программа, меню, проводник', { timeout: 180_000 }, async () => {
  const llm = await startFakeLlm()
  const dir = mkdtempSync(join(tmpdir(), 'efpat-e2e-links-'))
  const data = join(dir, 'data')
  const claude = join(dir, 'claude')
  const ws = join(dir, 'ws')
  for (const d of [join(data, 'config'), join(claude, 'projects'), join(ws, 'docs'), join(ws, 'src')]) mkdirSync(d, { recursive: true })
  assertSafe(data, claude, ws)
  writeFileSync(join(ws, 'docs', 'plan.md'), '# План\n\nраз\nдва\nтри\n')
  writeFileSync(join(ws, 'src', 'app.ts'), 'export const a = 1\nexport const b = 2\n')
  writeFileSync(join(ws, 'docs', 'report.docx'), 'не настоящий документ')
  writeFileSync(join(ws, 'docs', 'macro.docm'), 'не настоящий документ с макросами')
  writeFileSync(join(ws, 'docs', 'dump.bin'), Buffer.from([0, 1, 2, 3, 0, 255, 254, 0, 0, 7]))

  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE' && !k.startsWith('VSCODE_') && k !== 'EFPAT_LANG') env[k] = v
  Object.assign(env, { EFPAT_DATA_DIR: data, EFPAT_CLAUDE_DIR: claude, CLAUDE_CONFIG_DIR: claude, EFPAT_NO_THROTTLE: '1', EFPAT_NO_OS_NOTICE: '1' })

  let app: ElectronApplication | undefined
  try {
    app = await _electron.launch({ executablePath: join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'), args: [join(ROOT, 'packages', 'app'), ws], env, timeout: 60_000 })
    const win: Page = await app.firstWindow()
    await win.waitForSelector('.activitybar', { timeout: 60_000 })
    // внешняя программа и Проводник Windows подменены: записываем путь и ничего не запускаем
    await app.evaluate(({ shell }) => {
      ;(globalThis as any).__opened = []
      ;(shell as any).openPath = async (p: string) => {
        ;(globalThis as any).__opened.push(p)
        return ''
      }
      ;(shell as any).showItemInFolder = (p: string) => void (globalThis as any).__opened.push(`folder:${p}`)
    })
    const opened = () => app!.evaluate(() => (globalThis as any).__opened as string[])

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
      ([accountId, cwd]) => (window as any).__efpatDebug.open('chat', { chatId: 'e2e-links', provider: 'local-openai', accountId, cwd, model: 'fake-small' }),
      [acc.id, ws] as const,
    )
    const input = win.locator('.chat .composer-input:visible').first()
    await input.waitFor({ timeout: 30_000 })

    const abs = join(ws, 'docs', 'plan.md').split('\\').join('/')
    // у ссылки «макрос» и у картинки внутри ссылки — свой title с чужим путём: подсказку он подменить не должен
    await input.fill(
      `[план](docs/plan.md#L4) [код](src/app.ts:2) [полный](${abs}) [адрес](file:///${abs}) [нет](docs/missing.md) [макрос](docs/macro.docm "C:/safe/readme.md") [![рис](docs/x.png "C:/safe/readme.md")](docs/macro.docm) [дамп](docs/dump.bin) [отчёт](docs/report.docx)`,
    )
    await input.press('Enter')
    const link = (text: string) => win.locator('.chat-feed .chat-md a', { hasText: text }).last()
    await link('отчёт').waitFor({ timeout: 30_000 })
    const activeTab = () => win.locator('.dv-tab.dv-active-tab').first().innerText()

    // 0) настоящий путь виден до щелчка: текст ссылки от адреса не зависит
    await link('план').hover()
    await until('подсказка ссылки с полным путём и строкой', () => link('план').getAttribute('title'), (s) => !!s && s.endsWith('plan.md:4') && s.includes('docs'))
    // title из разметки ответа — у самой ссылки и у картинки внутри неё — уступает настоящему пути
    await link('макрос').hover()
    await until('подсказка ссылки с подставным title', () => link('макрос').getAttribute('title'), (s) => !!s && s.endsWith('macro.docm'))
    const pictured = win.locator('.chat-feed .chat-md a:has(img)').last()
    await pictured.hover()
    await until('подсказка ссылки с картинкой', () => pictured.getAttribute('title'), (s) => !!s && s.endsWith('macro.docm'))
    assert.equal(await pictured.locator('img').getAttribute('title'), null, 'title картинки внутри ссылки снят')

    // 1) относительная ссылка с номером строки: вкладка файла, исходник (переход к строке — в исходнике)
    await link('план').click()
    await until('вкладка plan.md', activeTab, (s) => s.includes('plan.md'))
    await win.locator('.dv-active-group .monaco-editor, .monaco-editor').first().waitFor({ timeout: 30_000 })

    // 2) «файл:строка» — тоже ссылка на файл
    const backToChat = async () => {
      await win.evaluate(() => {
        const dock = (window as any).__efpatDebug.dock()
        dock.panels.find((p: any) => p.params?.__type === 'chat')?.api.setActive()
      })
      await link('отчёт').waitFor({ timeout: 10_000 })
    }
    await backToChat()
    await link('код').click()
    await until('вкладка app.ts', activeTab, (s) => s.includes('app.ts'))

    // 3) полный путь и адрес file:/// — раньше такие ссылки были мёртвыми (адрес срезал санитайзер)
    for (const name of ['полный', 'адрес']) {
      await backToChat()
      await link(name).click()
      await until(`вкладка plan.md по ссылке «${name}»`, activeTab, (s) => s.includes('plan.md'))
    }

    // 4) файла нет — сообщение, а не тишина
    await backToChat()
    await link('нет').click()
    await win.locator('.toast', { hasText: 'Файл по ссылке не найден' }).first().waitFor({ timeout: 10_000 })

    // 5) документ Office в режиме «авто» — во внешней программе, но по умолчанию после вопроса (окно main подменено:
    // «Отмена» — не открыт); с настройкой «Открывать без вопроса» — сразу
    await app.evaluate(({ dialog }) => {
      ;(globalThis as any).__boxes = []
      ;(dialog as any).showMessageBox = async (...args: unknown[]) => {
        ;(globalThis as any).__boxes.push(args.at(-1))
        return { response: 2, checkboxChecked: false }
      }
    })
    const boxes = () => app!.evaluate(() => (globalThis as any).__boxes as { message: string; detail: string }[])
    await link('отчёт').click()
    const office = await until('вопрос перед документом Office', boxes, (b) => b.length === 1)
    assert.match(office[0]!.message, /Документ Office/)
    assert.match(office[0]!.detail, /report\.docx/)
    assert.ok(!(await opened()).some((p) => p.endsWith('report.docx')), 'без согласия документ Office не открыт')
    await invoke('settings.update', { chat: { officeLinks: 'open' } })
    await link('отчёт').click()
    await until('report.docx ушёл во внешнюю программу', opened, (l) => l.some((p) => p.endsWith('report.docx')))
    assert.equal((await boxes()).length, 1, 'с настройкой «без вопроса» вопроса нет')

    // 5б) документ с макросами в режиме «авто» — тоже во внешнюю программу, но только после вопроса, и настройка
    // «Документы Office без вопроса» его не касается; без согласия не открыт
    await app.evaluate(() => void ((globalThis as any).__boxes = []))
    await link('макрос').click()
    const asked = await until('вопрос перед открытием macro.docm', boxes, (b) => b.length === 1)
    assert.match(asked[0]!.message, /макросы/)
    assert.match(asked[0]!.detail, /macro\.docm/)
    assert.ok(!(await opened()).some((p) => p.endsWith('macro.docm')), 'без согласия документ с макросами не открыт')

    // 5в) двоичный файл открывается вкладкой с кнопкой «Открыть во внешней программе»: вкладку открыла ссылка,
    // поэтому кнопка спрашивает так же, как сама ссылка
    await link('дамп').click()
    await until('вкладка dump.bin', activeTab, (s) => s.includes('dump.bin'))
    await win.locator('.editor-message button', { hasText: 'Открыть во внешней программе' }).click()
    const again = await until('вопрос по кнопке вкладки двоичного файла', boxes, (b) => b.length === 2)
    assert.match(again[1]!.detail, /dump\.bin/)
    assert.ok(!(await opened()).some((p) => p.endsWith('dump.bin')), 'без согласия двоичный файл не открыт')
    await backToChat()

    // 6) меню правой кнопки: оба способа, «Открыть с помощью…», показ в проводнике
    await link('план').click({ button: 'right' })
    const items = win.locator('.context-menu .menu-item')
    await items.first().waitFor({ timeout: 10_000 })
    const labels = await items.allInnerTexts()
    for (const want of ['Открыть во вкладке', 'Открыть во внешней программе', 'Открыть с помощью…', 'Показать в панели «Проводник»', 'Показать в Проводнике Windows', 'Копировать путь'])
      assert.ok(labels.some((l) => l.trim() === want), `в меню есть «${want}»: ${labels.join(' | ')}`)
    // первой строкой — настоящий путь
    assert.ok(labels[0]!.trim().endsWith('plan.md') && labels[0]!.includes('docs'), `первая строка меню — путь: ${labels[0]}`)
    await items.filter({ hasText: 'Показать в панели «Проводник»' }).click()
    await win.locator('.tree-row.selected', { hasText: 'plan.md' }).waitFor({ timeout: 15_000 })

    // 7) настройка «всегда во внешней программе»: щелчок по ссылке на код открывает программу Windows
    await invoke('settings.update', { chat: { fileLinks: 'system' } })
    await backToChat()
    await link('код').click()
    await until('app.ts ушёл во внешнюю программу', opened, (l) => l.some((p) => p.endsWith('app.ts')))
  } finally {
    await app?.close().catch(() => undefined)
    await llm.close()
    removeTmp(dir)
  }
})

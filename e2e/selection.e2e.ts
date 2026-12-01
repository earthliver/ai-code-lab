// «Спросить ИИ о выделенном»: выделение в редакторе (Ctrl+I), в просмотре Markdown (кнопка, меню правой кнопки) и в ленте
// чата → запрос → чат → текст в поле ввода с путём, строками и фрагментом. Чат — по ключу Claude API (видит только
// фрагмент); ничего не отправляется, сети нет — ответ в ленту подставлен событиями. Всё во временной папке.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright'
import { removeTmp } from './tmp'
import { ELECTRON } from './electronPath'
import { DOC_START } from './keys'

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
    await new Promise((r) => setTimeout(r, 200))
  } while (Date.now() < end)
  throw new Error(`E2E: не дождались — ${what}; последнее: ${String(last!).slice(0, 400)}`)
}

const SPEC = [
  '# Платёжный модуль', // 1
  '', // 2
  'Пользователь подтверждает платёж.', // 3
  'Система отправляет квитанцию на почту.', // 4
  '', // 5
  '## Ошибки', // 6
  '', // 7
  'Если банк не ответил за 30 секунд — повторить запрос.', // 8
].join('\n')

test('спросить ИИ о выделенном: редактор, просмотр Markdown и лента чата → поле ввода чата', { timeout: 180_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'efpat-e2e-sel-'))
  const data = join(dir, 'data')
  const claude = join(dir, 'claude')
  const ws = join(dir, 'ws')
  for (const d of [data, claude, ws]) mkdirSync(d, { recursive: true })
  assertSafe(data, claude, ws)
  writeFileSync(join(ws, 'spec.md'), SPEC + '\n')
  // запросы команды в папке проекта: временная папка не доверена — меню их не читает, а предлагает доверять
  mkdirSync(join(ws, '.efpat'))
  writeFileSync(join(ws, '.efpat', 'prompts.json'), JSON.stringify({ version: 1, prompts: [{ title: 'Командный запрос', text: 'x' }] }))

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

    // чат по ключу API: файлов не видит — фрагмент уходит текстом
    const acc = (await invoke('accounts.add', { provider: 'anthropic-api', label: 'E2E API', model: 'fake-small' })) as { id: string }
    await invoke('accounts.setKey', { id: acc.id, key: 'sk-ant-e2e-0123456789abcdef' })
    await open('chat', { chatId: 'e2e-sel-chat', provider: 'anthropic-api', accountId: acc.id, cwd: ws, model: 'fake-small', title: 'Чат E2E' })
    const composer = win.locator('.chat .composer-input').first()
    await composer.waitFor({ timeout: 30_000 })

    // свои запросы: подходящий файлу — в меню, с маской *.txt — нет
    await invoke('settings.update', {
      prompts: {
        items: [
          { id: 'p1', title: 'Проверить по чек-листу ФС', text: 'Проверь по чек-листу: исполнитель, данные, ошибки.', edits: false, files: '*.md' },
          { id: 'p2', title: 'Только для текстов', text: 'x', edits: false, files: '*.txt' },
        ],
      },
    })

    // 0) «Настройки»: разделы свёрнуты; «Спросить ИИ о выделенном» (раздел модуля) → «Открыть редактор запросов»
    await open('settings', {})
    await win.locator('.settings-section-head', { hasText: /^Спросить ИИ о выделенном$/ }).waitFor({ timeout: 15_000 })
    assert.equal(await win.locator('.settings-section-body').count(), 0, 'при открытии все разделы свёрнуты')
    await win.locator('.settings-section-head', { hasText: /^Спросить ИИ о выделенном$/ }).click()
    await win.locator('.settings-section-body .btn', { hasText: 'Открыть редактор запросов' }).click()
    const pe = win.locator('.prompts-editor')
    await pe.waitFor({ timeout: 15_000 })
    // командный файл недоверенной папки не читается — в списке подсказка
    await pe.locator('.pe-list', { hasText: 'Папка не доверена' }).waitFor({ timeout: 15_000 })
    // свои запросы прежнего вида (prompts.items, 1.0.4–1.0.5) — в разделе «Мои»
    await pe.locator('.pe-section[data-section="mine"] .pe-item', { hasText: 'Проверить по чек-листу ФС' }).waitFor({ timeout: 10_000 })
    const button = (text: string | RegExp) => pe.locator('.pe-actions .btn, .pe-toolbar .btn', { hasText: text })
    const dialogButton = (text: string) => win.locator('.dialog .dialog-buttons .btn', { hasText: text })
    // встроенный «Перевести» убран из меню, «Вопросы к заказчику» переименован, «Объяснить» — на шаг ниже
    await pe.locator('.pe-item', { hasText: 'Перевести RU ↔ EN' }).click()
    await button('Убрать из меню').click()
    await pe.locator('.pe-item.dim', { hasText: 'Перевести RU ↔ EN' }).waitFor({ timeout: 10_000 })
    await pe.locator('.pe-item', { hasText: 'Вопросы к заказчику' }).click()
    await pe.locator('.pe-field input').first().fill('Вопросы заказчику по ФС')
    await button(/^Сохранить$/).click()
    await pe.locator('.pe-item', { hasText: 'Вопросы заказчику по ФС' }).locator('.pe-item-note', { hasText: 'изменён' }).waitFor({ timeout: 10_000 })
    await pe.locator('.pe-item', { hasText: /^Объяснить$/ }).click()
    await pe.locator('.pe-actions .btn[title="Ниже"]').click()
    // «Тест-кейсы» — в раздел «Общие»: это быстрое меню (правая кнопка над выделением)
    await pe.locator('.pe-item', { hasText: 'Тест-кейсы' }).click()
    await pe.locator('select.pe-section-select').first().selectOption('general')
    await pe.locator('.pe-section[data-section="general"] .pe-item.active', { hasText: 'Тест-кейсы' }).waitFor({ timeout: 10_000 })
    await pe.locator('.pe-quick-note').waitFor({ timeout: 10_000 })
    // новый раздел «Аналитика» и в нём свой запрос
    await pe.locator('.pe-new-section').click()
    await pe.locator('.pe-field input').first().fill('Аналитика')
    await button('Добавить раздел').click()
    await pe.locator('.pe-section-head.active', { hasText: 'Аналитика' }).waitFor({ timeout: 10_000 })
    await button('Запрос в раздел').click()
    await pe.locator('.pe-field input').first().fill('Из редактора запросов')
    await pe.locator('.pe-text').fill('Сделай сводку требований.')
    await pe.locator('.pe-field input').nth(1).fill('*.md')
    await button(/^Добавить$/).click()
    await pe.locator('.pe-item.active', { hasText: 'Из редактора запросов' }).waitFor({ timeout: 10_000 })
    // раздел «Аналитика» — наверх, перетаскиванием на заголовок «Мои»
    // перетаскивание HTML5 из Playwright изредка не доходит до drop (~1 из 10) — до трёх попыток; повтор безвреден
    await until(
      'раздел перетащен наверх',
      async () => {
        const first = await pe.locator('.pe-section-head').first().textContent()
        if (first?.includes('Аналитика')) return first
        await pe.locator('.pe-section-head', { hasText: 'Аналитика' }).dragTo(pe.locator('.pe-section-head', { hasText: 'Мои' }))
        await new Promise((r) => setTimeout(r, 500))
        return pe.locator('.pe-section-head').first().textContent()
      },
      (v) => !!v?.includes('Аналитика'),
      15_000,
    )
    const readSections = async () => ((await invoke('settings.get', undefined)) as { prompts: { items: unknown[]; builtin: unknown[]; sections: any[] | null } }).prompts
    const edited = await readSections()
    assert.deepEqual(edited.items, [], 'прежние поля после первой правки пусты')
    assert.deepEqual(edited.builtin, [])
    assert.deepEqual(
      edited.sections!.map((x) => x.title ?? x.key),
      ['Аналитика', 'mine', 'general', 'spec'],
    )
    assert.deepEqual(
      edited.sections![2].items.map((i: any) => i.ref),
      ['improve', 'explain', 'shorten', 'tests'],
      '«Перевести» убран, «Объяснить» ниже «Улучшить», «Тест-кейсы» перенесены в «Общие»',
    )
    assert.deepEqual(
      edited.sections![3].items.find((i: any) => i.ref === 'questions'),
      { id: 'questions', ref: 'questions', title: 'Вопросы заказчику по ФС' },
    )
    assert.deepEqual(
      edited.sections![1].items.map((i: any) => i.title),
      ['Проверить по чек-листу ФС', 'Только для текстов'],
    )

    // экспорт в файл (окно Windows подменено), затем «Восстановить по умолчанию»
    const exportPath = join(dir, 'prompts-export.json')
    await app.evaluate(({ dialog }, path) => {
      dialog.showSaveDialog = (async () => ({ canceled: false, filePath: path })) as never
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [path] })) as never
    }, exportPath)
    await button('Экспорт…').click()
    await until('файл экспорта', async () => (existsSync(exportPath) ? readFileSync(exportPath, 'utf8') : ''), (v) => v.length > 0, 10_000)
    const exported = JSON.parse(readFileSync(exportPath, 'utf8'))
    assert.equal(exported.format, 'efpat-selection-prompts')
    assert.deepEqual(exported.sections, edited.sections)
    await button('Восстановить по умолчанию').click()
    await dialogButton('Восстановить').first().click()
    await until('исходное меню', () => readSections(), (p) => p.sections === null, 10_000)
    await until('разделов три', () => pe.locator('.pe-section-head').count(), (n) => n === 3, 10_000)
    assert.equal(await pe.locator('.pe-item.dim').count(), 0, 'все встроенные снова в меню')
    // раздел «Для спецификаций» удалён — его встроенные уходят в «Встроенные не в меню»
    await pe.locator('.pe-section-head', { hasText: 'Для спецификаций' }).click()
    await button('Удалить раздел').click()
    await dialogButton('Удалить раздел').click()
    await until('встроенные не в меню', () => pe.locator('.pe-item.dim').count(), (n) => n === 9, 10_000)
    // импорт: «Заменить» — меню как в файле; повторный «Дополнить» ничего не добавляет
    await button('Импорт…').click()
    await dialogButton('Заменить').click()
    await until('меню из файла', () => readSections(), (p) => JSON.stringify(p.sections) === JSON.stringify(exported.sections), 10_000)
    await button('Импорт…').click()
    await dialogButton('Дополнить').click()
    await win.locator('.toast', { hasText: 'Добавлено запросов: 0' }).waitFor({ timeout: 10_000 })
    assert.equal(JSON.stringify((await readSections()).sections), JSON.stringify(exported.sections), 'повторы не добавляются')

    // 1) редактор: строки 3–4 выделены клавиатурой, Ctrl+I → «Проверить требование» → в этот чат
    await open('file', { path: join(ws, 'spec.md'), mode: 'source' })
    const editor = win.locator('.code-view .view-lines').first()
    await editor.waitFor({ timeout: 30_000 })
    await editor.click()
    await win.keyboard.press(DOC_START)
    await win.keyboard.press('ArrowDown')
    await win.keyboard.press('ArrowDown')
    await win.keyboard.press('Shift+ArrowDown')
    await win.keyboard.press('Shift+ArrowDown')
    // кнопка над выделением появляется, когда оно устоялось
    await win.locator('.code-view .ask-ai-btn').waitFor({ state: 'visible', timeout: 10_000 })
    await win.keyboard.press('ControlOrMeta+i')
    await win.locator('.qi-input').waitFor({ timeout: 10_000 })
    assert.match((await win.locator('.qi-input').getAttribute('placeholder')) ?? '', /spec\.md, строки 3–4/)
    await win.locator('.qi-row', { hasText: 'Проверить по чек-листу ФС' }).waitFor({ timeout: 10_000 })
    await win.locator('.qi-row', { hasText: 'Запросы проекта не загружены' }).waitFor({ timeout: 10_000 })
    assert.equal(await win.locator('.qi-row', { hasText: 'Только для текстов' }).count(), 0, 'маска *.txt не подходит .md')
    assert.equal(await win.locator('.qi-row', { hasText: 'Командный запрос' }).count(), 0, 'файл недоверенной папки не читается')
    // правки из редактора запросов: свой — в меню, убранный встроенный — нет, переименованный — под новым именем
    await win.locator('.qi-row', { hasText: 'Из редактора запросов' }).waitFor({ timeout: 10_000 })
    await win.locator('.qi-row', { hasText: 'Вопросы заказчику по ФС' }).waitFor({ timeout: 10_000 })
    await win.locator('.qi-row', { hasText: 'Настроить запросы…' }).waitFor({ timeout: 10_000 })
    assert.equal(await win.locator('.qi-row', { hasText: 'Перевести RU ↔ EN' }).count(), 0, 'убранный встроенный не в меню')
    // раздел «Аналитика» перенесён наверх — его запрос в меню раньше «Моих»
    const rows = await win.locator('.qi-row').allTextContents()
    const at = (x: string) => rows.findIndex((r) => r.includes(x))
    assert.ok(at('Из редактора запросов') < at('Проверить по чек-листу ФС'), rows.join(' | '))
    await win.locator('.qi-input').fill('Проверить требование')
    await win.locator('.qi-row', { hasText: 'Проверить требование' }).first().click()
    // куда: новый чат с агентом или открытый чат
    await win.locator('.qi-row', { hasText: 'Новый чат с агентом' }).waitFor({ timeout: 10_000 })
    await win.locator('.qi-row', { hasText: 'Чат E2E' }).first().click()
    const first = await until('запрос в поле ввода', () => composer.inputValue(), (v) => v.includes('Проверить требование'))
    assert.match(first, /^Проверить требование: spec\.md, строки 3–4\n/)
    assert.match(first, /Фрагмент: `spec\.md`, строки 3–4\./)
    assert.match(first, /~~~markdown\nПользователь подтверждает платёж\.\nСистема отправляет квитанцию на почту\.\n~~~/)
    assert.match(first, /Остального файла у тебя нет — опирайся на фрагмент\./)
    assert.doesNotMatch(first, /Ошибки/, 'уходит только выделенное')
    await composer.fill('')

    // 1б) свой запрос: его текст — заданием модели (вставка сделала активным чат — назад к файлу)
    await open('file', { path: join(ws, 'spec.md') })
    await win.locator('.code-view .view-lines:visible').first().click()
    await win.keyboard.press(DOC_START)
    await win.keyboard.press('Shift+ArrowDown')
    await win.keyboard.press('ControlOrMeta+i')
    await win.locator('.qi-row', { hasText: 'Проверить по чек-листу ФС' }).first().click()
    await win.locator('.qi-row', { hasText: 'Чат E2E' }).first().click()
    const mine = await until('свой запрос в поле ввода', () => composer.inputValue(), (v) => v.includes('чек-листу ФС'))
    assert.match(mine, /^Проверить по чек-листу ФС: spec\.md, строка 1\nПроверь по чек-листу: исполнитель, данные, ошибки\./)
    await composer.fill('')

    // 1в) быстрое меню редактора: правая кнопка (Shift+F10) над выделением — пункты раздела «Общие»
    await open('file', { path: join(ws, 'spec.md') })
    await win.locator('.code-view .view-lines:visible').first().click()
    await win.keyboard.press(DOC_START)
    await win.keyboard.press('Shift+ArrowDown')
    await win.keyboard.press('Shift+F10')
    await win.locator('.monaco-menu .action-label', { hasText: 'Улучшить формулировку' }).first().waitFor({ timeout: 10_000 })
    assert.equal(await win.locator('.monaco-menu .action-label', { hasText: 'Проверить требование' }).count(), 0, 'в быстром меню только «Общие»')
    // меню Monaco глотает щелчок сразу после появления: навести, подождать, как человек, и щёлкнуть
    const quickItem = win.locator('.monaco-menu .action-label', { hasText: 'Тест-кейсы' }).first()
    await quickItem.hover()
    await new Promise((r) => setTimeout(r, 400))
    await quickItem.click()
    await win.locator('.qi-row', { hasText: 'Чат E2E' }).first().click()
    const quick = await until('запрос из быстрого меню', () => composer.inputValue(), (v) => v.includes('Тест-кейсы'))
    assert.match(quick, /^Тест-кейсы: spec\.md, строка 1\n/)
    await composer.fill('')

    // 2) просмотр: часть абзаца выделена мышью — кнопка; правая кнопка → «Объяснить» → тот же чат
    // вставка сделала активным чат: назад к файлу и переключатель «Просмотр» над ним
    await open('file', { path: join(ws, 'spec.md') })
    await win.locator('.editor-toolbar .btn:visible', { hasText: 'Просмотр' }).first().click()
    const para = win.locator('.markdown-body p', { hasText: 'Система отправляет' }).first()
    await para.waitFor({ timeout: 30_000 })
    const box = await para.evaluate((p) => {
      const node = p.firstChild!
      const text = node.textContent ?? ''
      const at = text.indexOf('квитанцию')
      const r = document.createRange()
      r.setStart(node, at)
      r.setEnd(node, at + 'квитанцию'.length)
      const sel = window.getSelection()!
      sel.removeAllRanges()
      sel.addRange(r)
      p.closest('.markdown-body')!.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
      const b = r.getBoundingClientRect()
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
    })
    await win.locator('.markdown-scroll .ask-ai-btn.floating').waitFor({ state: 'visible', timeout: 10_000 })
    await win.mouse.click(box.x, box.y, { button: 'right' })
    // меню просмотра: быстрое меню — раздел «Общие» вместе с перенесёнными туда «Тест-кейсами», без «Для спецификаций»
    await win.locator('.context-menu .menu-item', { hasText: 'Тест-кейсы' }).waitFor({ timeout: 10_000 })
    assert.equal(await win.locator('.context-menu .menu-item', { hasText: 'Проверить требование' }).count(), 0)
    await win.locator('.context-menu .menu-item', { hasText: 'Объяснить' }).click()
    await win.locator('.qi-row', { hasText: 'Чат E2E' }).first().click()
    const second = await until('запрос из просмотра', () => composer.inputValue(), (v) => v.includes('Объяснить'))
    assert.match(second, /^Объяснить: spec\.md, строки 3–4\n/)
    assert.match(second, /В просмотре выделено: «квитанцию»\./)
    assert.match(second, /~~~markdown\nПользователь подтверждает платёж\.\nСистема отправляет квитанцию на почту\.\n~~~/)

    // 2б) дифф: «Объяснить изменения» → «Что изменилось в требованиях» → в чат уходят куски диффа
    await composer.fill('')
    const after = SPEC.replace('30 секунд', '60 секунд')
    await open('diff', { kind: 'text', key: 'e2e-diff', title: 'spec.md (было ↔ стало)', path: join(ws, 'spec.md'), left: SPEC, right: after, leftLabel: 'Было', rightLabel: 'Стало' })
    await win.locator('.diff-explain:visible').waitFor({ timeout: 30_000 })
    await until(
      'дифф посчитан и меню открыто',
      async () => {
        // меню уже открыто, а пункты дорисовываются — второй щелчок попал бы в подложку меню
        if (!(await win.locator('.qi-backdrop').count())) await win.locator('.diff-explain:visible').click()
        return win.locator('.qi-row', { hasText: 'Что изменилось в требованиях' }).count()
      },
      (n) => n > 0,
      15_000,
    )
    await win.locator('.qi-row', { hasText: 'Что изменилось в требованиях' }).first().click()
    await win.locator('.qi-row', { hasText: 'Чат E2E' }).first().click()
    const diff = await until('куски диффа в поле ввода', () => composer.inputValue(), (v) => v.includes('~~~diff'))
    assert.match(diff, /^Что изменилось в требованиях: spec\.md \(Было → Стало\)\n/)
    assert.match(diff, /-Если банк не ответил за 30 секунд — повторить запрос\.\n\+Если банк не ответил за 60 секунд — повторить запрос\./)
    assert.match(diff, /@@ -5,4 \+5,4 @@/)

    // 3) ничего не выделено — подсказка вместо меню
    await composer.fill('')
    await open('file', { path: join(ws, 'spec.md') })
    await win.locator('.markdown-scroll .markdown-body:visible').first().waitFor({ timeout: 10_000 })
    await win.evaluate(() => window.getSelection()?.removeAllRanges())
    await win.keyboard.press('ControlOrMeta+i')
    await win.locator('.toast', { hasText: 'Выделите текст в файле' }).waitFor({ timeout: 10_000 })

    // 4) лента чата: ответ с абзацем и таблицей подставлен событиями (как пришёл бы от движка)
    await win.evaluate(() => {
      ;(window as any).__efpatDebug
        .dock()
        .panels.find((p: any) => p.params?.chatId === 'e2e-sel-chat')
        ?.api.setActive()
      const c = (window as any).__efpatDebug.chat('e2e-sel-chat')
      const answer = [
        'Платёж проходит в два шага: подтверждение и квитанция.',
        '',
        '| Поле | Тип |',
        '|---|---|',
        '| amount | decimal |',
        '| currency | string |',
        '',
        '```mermaid',
        'sequenceDiagram',
        '  Клиент->>Банк: платёж',
        '```',
        '',
        '```plantuml',
        '@startuml',
        'Клиент -> Банк : платёж',
        'Банк --> Клиент : квитанция',
        '@enduml',
        '```',
        '',
        '```plantuml',
        'Клиент -> Банк : платёж',
        'это не -> -> схема ((',
        '```',
      ].join('\n')
      const events = [
        { type: 'user.message', id: 'e2e-u1', text: 'Опиши поля платежа' },
        { type: 'turn.started', turnId: 'e2e-t1' },
        { type: 'message.started', messageId: 'e2e-m1', model: 'fake-small' },
        { type: 'text.final', messageId: 'e2e-m1', index: 0, text: answer },
        { type: 'turn.completed', turnId: 'e2e-t1', stop: 'end_turn', durationMs: 1000 },
      ]
      let ts = Date.now()
      for (const event of events) c.builder.apply({ sessionId: 'e2e-sel-chat', seq: c.builder.lastSeq + 1, ts: ts++, event })
      c.listeners.forEach((l: () => void) => l())
    })
    const table = win.locator('.chat .chat-feed .chat-md table').first()
    await table.waitFor({ timeout: 15_000 })
    // схемы Mermaid и PlantUML нарисованы прямо в ленте (PlantUML — свой движок с Graphviz на WebAssembly, CSP окна
    // настоящая), под схемой — «Код» и «Копировать код»
    const diagram = win.locator('.chat .chat-md .plantuml-diagram')
    await diagram.locator('.diagram-view svg').waitFor({ timeout: 60_000 })
    assert.match((await diagram.locator('.diagram-view svg').innerHTML()) ?? '', /квитанция/, 'подписи PlantUML в SVG')
    await win.locator('.chat .chat-md .mermaid-diagram .diagram-view svg').waitFor({ timeout: 30_000 })
    // третья схема с ошибкой: движок рисует ошибку картинкой — её узнаём, остаётся код, под ним строка и причина
    // (строка — в присланном тексте, без добавленного @startuml)
    const failed = win.locator('.chat .chat-md .diagram-error')
    await failed.waitFor({ timeout: 30_000 })
    assert.equal(await failed.count(), 1, 'построены две схемы из трёх')
    assert.match(await failed.innerText(), /^Схема PlantUML не построена: строка 2: Syntax Error\?/)
    assert.equal(await win.locator('.chat .chat-md .plantuml-diagram').count(), 1, 'ошибка не показана схемой')
    assert.ok(await diagram.locator('.diagram-code').isHidden(), 'код схемы скрыт, пока не попросили')
    await diagram.locator('.diagram-bar .diagram-btn', { hasText: 'Код' }).click()
    assert.match((await diagram.locator('.diagram-code').innerText()) ?? '', /Клиент -> Банк : платёж/)
    assert.equal(await win.locator('.chat .chat-md script, .chat .chat-md foreignObject').count(), 0, 'SVG очищен')
    // 4а) таблица целиком (от первой ячейки до последней, как мышью) → кнопка над выделением, Ctrl+I → «Диаграмма
    // PlantUML» → «Этот чат»: уходит исходник Markdown таблицы
    await table.evaluate((el) => {
      const cells = el.querySelectorAll('th, td')
      const first = cells[0]!.firstChild!
      const last = cells[cells.length - 1]!.firstChild!
      const r = document.createRange()
      r.setStart(first, 0)
      r.setEnd(last, (last.textContent ?? '').length)
      const sel = window.getSelection()!
      sel.removeAllRanges()
      sel.addRange(r)
      el.closest('.chat-feed')!.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })
    await win.locator('.chat-feed .ask-ai-btn.floating').waitFor({ state: 'visible', timeout: 10_000 })
    await win.keyboard.press('ControlOrMeta+i')
    await win.locator('.qi-input').waitFor({ timeout: 10_000 })
    assert.match((await win.locator('.qi-input').getAttribute('placeholder')) ?? '', /Фрагмент чата «Чат E2E»/)
    await win.locator('.qi-row', { hasText: 'Диаграмма PlantUML' }).waitFor({ timeout: 10_000 })
    assert.equal(await win.locator('.qi-row', { hasText: 'Сверить с остальным документом' }).count(), 0, 'у фрагмента чата нет документа')
    assert.equal(await win.locator('.qi-row', { hasText: 'Проверить по чек-листу ФС' }).count(), 0, 'запрос с маской файлов — не для чата')
    await win.locator('.qi-row', { hasText: 'Диаграмма PlantUML' }).first().click()
    // куда: «Этот чат» первым и выбран
    await win.locator('.qi-row.active', { hasText: 'Этот чат' }).waitFor({ timeout: 10_000 })
    await win.locator('.qi-row', { hasText: 'Новый чат с агентом' }).waitFor({ timeout: 10_000 })
    await win.keyboard.press('Enter')
    const plant = await until('фрагмент таблицы в поле ввода', () => composer.inputValue(), (v) => v.includes('PlantUML'))
    assert.match(plant, /^Диаграмма PlantUML: фрагмент чата «Чат E2E»\n/)
    assert.match(plant, /```plantuml/)
    assert.match(plant, /Фрагмент ответа модели из этого чата \(выше в переписке\):\n~~~markdown\n\| Поле \| Тип \|\n\|---\|---\|\n\| amount \| decimal \|\n\| currency \| string \|\n~~~/)
    await composer.fill('')

    // 4б) часть абзаца → правая кнопка → быстрое меню «Объяснить» → «Этот чат»: уходят выделенные слова
    const answerPara = win.locator('.chat .chat-feed .chat-md p', { hasText: 'два шага' }).first()
    // ответ со схемами выше окна — лента держится низа; абзац — в видимую часть, иначе щелчок уйдёт мимо
    await answerPara.evaluate((p) => {
      p.closest('.chat-feed')!.scrollTop = 0
    })
    await new Promise((r) => setTimeout(r, 200))
    const pbox = await answerPara.evaluate((p) => {
      const node = p.firstChild!
      const at = (node.textContent ?? '').indexOf('подтверждение')
      const r = document.createRange()
      r.setStart(node, at)
      r.setEnd(node, at + 'подтверждение'.length)
      const sel = window.getSelection()!
      sel.removeAllRanges()
      sel.addRange(r)
      const b = r.getBoundingClientRect()
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
    })
    await win.mouse.click(pbox.x, pbox.y, { button: 'right' })
    await win.locator('.context-menu .menu-item', { hasText: 'Спросить ИИ о выделенном' }).waitFor({ timeout: 10_000 })
    await win.locator('.context-menu .menu-item', { hasText: 'Объяснить' }).click()
    await win.locator('.qi-row.active', { hasText: 'Этот чат' }).click()
    const words = await until('выделенные слова в поле ввода', () => composer.inputValue(), (v) => v.includes('Объяснить'))
    assert.match(words, /^Объяснить: фрагмент чата «Чат E2E»\n/)
    assert.match(words, /:\n~~~\nподтверждение\n~~~\n/, 'часть абзаца — как на экране, без исходника блока')
  } finally {
    await app?.close().catch(() => undefined)
    assertSafe(dir)
    removeTmp(dir)
  }
})

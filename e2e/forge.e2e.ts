// Внешние Git-серверы в окне: метка «внешний», подключение GitLab через «Аккаунты», вкладки проекта и запроса на слияние,
// комментарий, файлы и «Сравнить рядом», слияние (окно подтверждения подменено в main), файлы репозитория без клона
// («Открыть проект на сервере…» → «Файлы»), клон из локального bare — с исключением доверия. Сеть не нужна: GitLab и GitHub — подделки на 127.0.0.1 (действуют только с EFPAT_DATA_DIR
// и EFPAT_E2E_FORGE=1).
//   npm run e2e
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { removeTmp } from './tmp'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright'
import { FAKE_GITHUB, FAKE_GITHUB_TOKEN, FAKE_GITLAB, FAKE_GITLAB_TOKEN, startFakeGitHub, startFakeGitLab } from '../packages/git/src/forge/testing'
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
    await new Promise((r) => setTimeout(r, 300))
  } while (Date.now() < end)
  throw new Error(`E2E: не дождались — ${what}`)
}

const settleMs = (ms: number) => new Promise((r) => setTimeout(r, ms))

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' }).toString()

function repo(dir: string, remote?: string): void {
  mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'config', 'user.name', 'E2E')
  git(dir, 'config', 'user.email', 'e2e@example.invalid')
  git(dir, 'config', 'core.autocrlf', 'false')
  writeFileSync(join(dir, 'README.md'), '# repo\n')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'init')
  if (remote) git(dir, 'remote', 'add', 'origin', remote)
}

test('Git-серверы: метка, подключение, запрос на слияние, комментарий, файлы, слияние, клон', { timeout: 240_000 }, async () => {
  const gl = await startFakeGitLab({ sshHost: 'gitlab.e2e.test' })
  const gh = await startFakeGitHub()
  const dir = mkdtempSync(join(tmpdir(), 'efpat-e2e-forge-'))
  const claude = join(dir, 'claude')
  const data = join(dir, 'data')
  const ws = join(dir, 'ws')
  for (const d of [join(claude, 'projects'), data, ws]) mkdirSync(d, { recursive: true })
  assertSafe(claude, data, ws)
  // внешний (ssh на «сервер» подделки) и локальный (удалённый — папка на диске) репозитории
  repo(join(ws, 'proj'), `git@gitlab.e2e.test:${FAKE_GITLAB.project}.git`)
  repo(join(dir, 'backup.git'))
  repo(join(ws, 'local'), join(dir, 'backup.git'))
  // источник клона — локальный bare (file:// разрешён только за воротами e2e)
  repo(join(dir, 'src'))
  git(dir, 'clone', '-q', '--bare', join(dir, 'src'), join(dir, 'remote.git'))

  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE' && !k.startsWith('VSCODE_')) env[k] = v
  Object.assign(env, { EFPAT_DATA_DIR: data, EFPAT_CLAUDE_DIR: claude, CLAUDE_CONFIG_DIR: claude, EFPAT_NO_THROTTLE: '1', EFPAT_NO_OS_NOTICE: '1', EFPAT_E2E_FORGE: '1' })
  delete env.EFPAT_LANG

  let app: ElectronApplication | undefined
  const csp: string[] = []
  try {
    app = await _electron.launch({ executablePath: ELECTRON, args: [join(ROOT, 'packages', 'app'), ws], env, timeout: 60_000 })
    const win: Page = await app.firstWindow()
    win.on('console', (m) => /Content Security Policy/i.test(m.text()) && csp.push(m.text()))
    await win.waitForSelector('.activitybar', { timeout: 60_000 })
    const invoke = (channel: string, req: unknown) =>
      win.evaluate(
        async ([c, r]) => {
          const res = await (window as any).efpat.invoke(c, r)
          if (!res.ok) throw Object.assign(new Error(res.error.message), { code: res.error.code })
          return res.value
        },
        [channel, req] as const,
      )

    // 1) метка «внешний»: у proj — хост сервера, у local (удалённый на диске) — нет
    await win.locator('.activity-item[title*="Git"]').click()
    const projHead = win.locator('.git-repo-head', { hasText: 'proj' })
    await projHead.locator('.git-external', { hasText: 'gitlab.e2e.test' }).waitFor({ timeout: 30_000 })
    assert.equal(await win.locator('.git-repo-head', { hasText: 'local' }).locator('.git-external').count(), 0)

    // 2) «Аккаунты» → «Git-серверы»: неверный токен не сохраняется, верный — карточка с пользователем
    await win.evaluate(() => (window as any).__efpatDebug.open('accounts', {}))
    await win.locator('h2#git-servers').waitFor({ timeout: 15_000 })
    await win.locator('button', { hasText: 'Подключить GitLab' }).click()
    const form = win.locator('.forge-form')
    await form.locator('input').nth(0).fill(gl.url)
    await form.locator('input[type=password]').fill('glpat-wrongwrongwrongwrong')
    await form.locator('button', { hasText: 'Проверить и сохранить' }).click()
    await win.locator('.toast', { hasText: /Токен не принят/ }).first().waitFor({ timeout: 15_000 })
    assert.equal(existsSync(join(data, 'config', 'git-servers.json')), false)
    await form.locator('input[type=password]').fill(FAKE_GITLAB_TOKEN)
    await form.locator('button', { hasText: 'Проверить и сохранить' }).click()
    await win.locator('.forge-card', { hasText: 'E2E User' }).waitFor({ timeout: 15_000 })
    assert.ok(!readFileSync(join(data, 'config', 'git-servers.json'), 'utf8').includes(FAKE_GITLAB_TOKEN), 'токен на диске не в открытом виде')

    // 3) метка стала ссылкой на проект: вкладка проекта, список запросов
    await win.locator('.activity-item[title*="Git"]').click()
    const chip = projHead.locator('.git-external.linked')
    await chip.waitFor({ timeout: 15_000 })
    await chip.click()
    await win.locator('.forge-editor .forge-row', { hasText: 'Add export button' }).waitFor({ timeout: 15_000 })
    await win.locator('.forge-editor .forge-row', { hasText: 'Add export button' }).click()

    // 4) вкладка запроса: описание без локальных путей и не-https ссылок, комментарий уходит на сервер
    const mr = win.locator('.forge-editor', { hasText: 'Можно слить' })
    await mr.waitFor({ timeout: 15_000 })
    const hrefs = await mr.locator('.forge-md a[href]').evaluateAll((as) => as.map((a) => a.getAttribute('href') ?? ''))
    assert.ok(hrefs.every((h) => h.startsWith('https://')), `только https-ссылки: ${hrefs.join(', ')}`)
    await mr.locator('.forge-note', { hasText: 'Looks good' }).waitFor({ timeout: 15_000 })
    await mr.locator('.forge-reply textarea').fill('E2E comment')
    await mr.locator('button', { hasText: 'Отправить комментарий' }).click()
    await until('комментарий на сервере', async () => gl.notes.length, (n) => n === 1)
    assert.equal(gl.notes[0]!.body, 'E2E comment')

    // 4б) замечания в чат: галочка → «В чат…»; открытых чатов нет — текст в буфер обмена с подсказкой
    await mr.locator('.forge-note', { hasText: 'Looks good' }).locator('.forge-note-pick').check()
    await mr.locator('.forge-pickbar', { hasText: 'Выбрано: 1' }).waitFor({ timeout: 5_000 })
    await mr.locator('.forge-pickbar button', { hasText: 'В чат…' }).click()
    await win.locator('.toast', { hasText: 'Открытых чатов нет' }).waitFor({ timeout: 10_000 })

    // 5) файлы: патч раскрывается, «Сравнить рядом» — вкладка диффа с базой и веткой
    await mr.locator('.ui-tab', { hasText: 'Файлы' }).click()
    await mr.locator('.forge-file-head', { hasText: 'app.ts' }).click()
    await mr.locator('.diff-line.add', { hasText: 'export const b = 3' }).waitFor({ timeout: 15_000 })

    // 5б) комментарий к строке: текст — окном в окне, подтверждение — окном Windows (подменено); на сервер — позиция
    await app.evaluate(({ dialog }) => {
      ;(globalThis as any).__boxes = []
      ;(dialog as any).showMessageBox = async (...args: unknown[]) => {
        ;(globalThis as any).__boxes.push(args.at(-1))
        return { response: 0, checkboxChecked: false }
      }
    })
    const line = mr.locator('.diff-line.add', { hasText: 'export const b = 3' })
    const newNo = Number(await line.locator('.diff-no').nth(1).textContent())
    await line.hover()
    await line.locator('.diff-comment').click()
    await win.locator('.dialog .dialog-input').fill('E2E line comment')
    await win.locator('.dialog .btn.primary').click()
    await until('комментарий к строке на сервере', async () => gl.lineNotes.length, (n) => n === 1)
    assert.equal(gl.lineNotes[0]!.body, 'E2E line comment')
    assert.equal(gl.lineNotes[0]!.position.new_line, newNo)
    assert.equal(gl.lineNotes[0]!.position.head_sha, FAKE_GITLAB.head)
    const cbox = (await app.evaluate(() => (globalThis as any).__boxes[0])) as { message: string }
    assert.match(cbox.message, /src\/app\.ts/)

    // «Сравнить рядом» видна при наведении на строку файла (мышь сейчас над диффом)
    await mr.locator('.forge-file-head', { hasText: 'app.ts' }).hover()
    await mr.locator('.forge-file-head', { hasText: 'app.ts' }).locator('button[title="Сравнить рядом"]').click()
    await win.locator('.diff-labels', { hasText: 'База' }).waitFor({ timeout: 15_000 })

    // 6) слияние: окно подтверждения в main подменено — проверяем его текст и что на сервер ушёл sha
    await app.evaluate(({ dialog }) => {
      ;(globalThis as any).__boxes = []
      ;(dialog as any).showMessageBox = async (...args: unknown[]) => {
        ;(globalThis as any).__boxes.push(args.at(-1))
        return { response: 0, checkboxChecked: false }
      }
    })
    await win.locator('.ed-tab', { hasText: 'Add export button' }).first().click()
    await mr.locator('.ui-tab', { hasText: 'Обсуждение' }).click()
    await mr.locator('button', { hasText: 'Слить…' }).click()
    await until('слияние на сервере', async () => gl.merges.length, (n) => n === 1)
    assert.equal((gl.merges[0]!.body as { sha: string }).sha, FAKE_GITLAB.head)
    const box = (await app.evaluate(() => (globalThis as any).__boxes[0])) as { message: string; detail: string }
    assert.match(box.message, /!3/)
    assert.match(box.detail, /feature\/export → main/)
    await win.locator('.forge-editor .ui-facts', { hasText: 'слит' }).first().waitFor({ timeout: 15_000 })

    // 6б) файлы на сервере без клона: «Открыть проект на сервере…» в панели Git → проект → вкладка на «Файлах»
    await win.locator('.activity-item[title*="Git"]').click()
    await win.locator('.view-actions button[title^="Открыть проект на сервере"]').click()
    await win.locator('.qi-row').filter({ has: win.locator('.qi-label', { hasText: /^grp\/proj$/ }) }).click()
    const files = win.locator('.forge-editor', { has: win.locator('.forge-tree') })
    await files.locator('.forge-tree .forge-row', { hasText: 'README.md' }).waitFor({ timeout: 15_000 })
    assert.deepEqual(await files.locator('.forge-tree .forge-row .forge-row-main').allTextContents(), ['docs', 'src', 'vendor', 'logo.png', 'README.md'], 'папки первыми, затем подмодуль и файлы')
    await files.locator('.forge-readme', { hasText: 'Read the guide' }).waitFor({ timeout: 15_000 })
    // дерево и файлы — по SHA ветки по умолчанию, а не по имени ветки
    assert.ok(gl.requests.some((q) => q.path.endsWith('/repository/tree') && q.query.ref === FAKE_GITLAB.base), 'дерево по SHA main')
    await files.locator('.forge-tree .forge-row', { hasText: 'docs' }).click()
    await files.locator('.forge-crumbs', { hasText: 'docs' }).waitFor({ timeout: 15_000 })
    await files.locator('.forge-tree .forge-row', { hasText: 'guide.md' }).click()
    // вкладка файла: markdown — просмотром, «Исходник» — Monaco только для чтения
    const fileTab = win.locator('.file-editor', { hasText: 'docs/guide.md' })
    await fileTab.locator('.forge-md', { hasText: 'Step one' }).waitFor({ timeout: 15_000 })
    // «Спросить ИИ о выделенном» и здесь: слова абзаца → правая кнопка → «Объяснить» → чат по ключу API; файла на диске
    // нет — в запросе версия и «остального файла у тебя нет»
    const acc = (await invoke('accounts.add', { provider: 'anthropic-api', label: 'E2E API', model: 'fake-small' })) as { id: string }
    await invoke('accounts.setKey', { id: acc.id, key: 'sk-ant-e2e-0123456789abcdef' })
    await win.evaluate(([a, w]) => (window as any).__efpatDebug.open('chat', { chatId: 'e2e-forge-chat', provider: 'anthropic-api', accountId: a, cwd: w, model: 'fake-small', title: 'Чат E2E' }), [acc.id, ws] as const)
    const composer = win.locator('.chat .composer-input').first()
    await composer.waitFor({ timeout: 30_000 })
    const backToFile = () => win.evaluate(() => (window as any).__efpatDebug.dock().panels.find((p: any) => p.params?.__type === 'forge-file')?.api.setActive())
    await backToFile()
    const step = fileTab.locator('.forge-md p', { hasText: 'Step one' }).first()
    const sbox = await step.evaluate((p) => {
      const node = p.firstChild!
      const at = (node.textContent ?? '').indexOf('run the tests')
      const r = document.createRange()
      r.setStart(node, at)
      r.setEnd(node, at + 'run the tests'.length)
      const sel = window.getSelection()!
      sel.removeAllRanges()
      sel.addRange(r)
      p.closest('.forge-file-preview')!.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
      const b = r.getBoundingClientRect()
      return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
    })
    await fileTab.locator('.forge-file-preview .ask-ai-btn.floating').waitFor({ state: 'visible', timeout: 10_000 })
    await win.mouse.click(sbox.x, sbox.y, { button: 'right' })
    await win.locator('.context-menu .menu-item', { hasText: 'Объяснить' }).click()
    await win.locator('.qi-row', { hasText: 'Чат E2E' }).first().click()
    const fromServer = await until('запрос из файла с сервера', () => composer.inputValue(), (v) => v.includes('Объяснить'))
    assert.match(fromServer, /^Объяснить: guide\.md, строка 3\n/)
    assert.match(fromServer, /`grp\/proj\/docs\/guide\.md`, строка 3 \(файл с сервера Git, версия [^;]+; на этом компьютере его нет\)\./)
    assert.match(fromServer, /~~~markdown\nStep one: run the tests\.\n~~~/)
    assert.match(fromServer, /В просмотре выделено: «run the tests»\./)
    assert.match(fromServer, /Остального файла у тебя нет — опирайся на фрагмент\./)
    await composer.fill('')
    await backToFile()
    await fileTab.locator('button', { hasText: 'Исходник' }).click()
    await fileTab.locator('.monaco-editor').waitFor({ timeout: 15_000 })
    // правка не проходит: в Monaco только для чтения ввод не меняет текст
    await fileTab.locator('.monaco-editor .view-lines').click()
    await win.keyboard.type('XYZ')
    await settleMs(300)
    assert.ok(!(await fileTab.locator('.monaco-editor .view-lines').innerText()).includes('XYZ'), 'файл с сервера только для чтения')
    // исходник: строка 3 клавиатурой → кнопка над выделением → Ctrl+I; «сверить с остальным документом» не предлагается
    await win.keyboard.press(DOC_START)
    await win.keyboard.press('ArrowDown')
    await win.keyboard.press('ArrowDown')
    await win.keyboard.press('Shift+End')
    await fileTab.locator('.code-view .ask-ai-btn').waitFor({ state: 'visible', timeout: 10_000 })
    await win.keyboard.press('ControlOrMeta+i')
    await win.locator('.qi-input').waitFor({ timeout: 10_000 })
    assert.match((await win.locator('.qi-input').getAttribute('placeholder')) ?? '', /guide\.md, строка 3/)
    await win.locator('.qi-row', { hasText: 'Проверить требование' }).first().waitFor({ timeout: 10_000 })
    assert.equal(await win.locator('.qi-row', { hasText: 'Сверить с остальным документом' }).count(), 0, 'агент не прочтёт файл, которого нет на диске')
    await win.keyboard.press('Escape')
    // повторный запрос «Файлов» возвращает к вкладке проекта; двоичный файл — сообщение, а не мусор
    const conns = (await invoke('forge.connections.list', undefined)) as { id: string; kind: string }[]
    const glc = conns.find((c) => c.kind === 'gitlab')!.id
    await win.evaluate(([c, p]) => (window as any).__efpatDebug.open('forge-project', { conn: c, project: p, tab: 'files' }), [glc, FAKE_GITLAB.project] as const)
    await files.locator('.forge-crumbs button').first().click()
    await files.locator('.forge-tree .forge-row', { hasText: 'logo.png' }).click()
    await win.locator('.file-editor .editor-message', { hasText: 'двоичный файл' }).waitFor({ timeout: 15_000 })
    // путь с «..» не проходит проверку канала и не уходит на сервер
    const before = gl.requests.length
    await assert.rejects(invoke('forge.tree', { conn: glc, project: FAKE_GITLAB.project, ref: FAKE_GITLAB.base, path: '../x' }))
    await assert.rejects(invoke('forge.file', { conn: glc, project: FAKE_GITLAB.project, ref: FAKE_GITLAB.base, path: 'a/../../b' }))
    assert.equal(gl.requests.length, before)

    // 7) клон: в папку рабочей области, сразу в панели Git, в trust.json — исключение
    const url = `file:///${join(dir, 'remote.git').replace(/\\/g, '/')}`
    await assert.rejects(invoke('git.clone', { url: '--upload-pack=calc', parent: ws, name: 'x', opId: 'bad' }), /«-»/)
    const r = (await invoke('git.clone', { url, parent: ws, name: 'cloned', opId: 'e2e-clone' })) as { path: string; inWorkspace: boolean }
    assert.equal(r.inWorkspace, true)
    assert.ok(existsSync(join(ws, 'cloned', 'README.md')))
    const trust = JSON.parse(readFileSync(join(data, 'config', 'trust.json'), 'utf8')) as string[]
    assert.ok(trust.some((x) => x.toLowerCase() === `!${join(ws, 'cloned').toLowerCase()}`), JSON.stringify(trust))
    await win.locator('.git-repo-head', { hasText: 'cloned' }).waitFor({ timeout: 30_000 })
    await assert.rejects(invoke('git.clone', { url, parent: ws, name: 'cloned', opId: 'again' }), /уже есть/)

    // 8) GitHub: подключение и список pull request
    const ghc = (await invoke('forge.connections.save', { kind: 'github', baseUrl: gh.url, token: FAKE_GITHUB_TOKEN })) as { id: string; user?: { username: string } }
    assert.equal(ghc.user?.username, 'e2e')
    const prs = (await invoke('forge.mrs', { conn: ghc.id, project: FAKE_GITHUB.repo, state: 'opened', scope: 'all' })) as { items: { number: number }[] }
    assert.deepEqual(
      prs.items.map((p) => p.number),
      [7],
    )
    assert.ok(gh.requests.every((q) => q.token === `Bearer ${FAKE_GITHUB_TOKEN}`))
    assert.ok(gl.requests.every((q) => q.token === null || q.token === FAKE_GITLAB_TOKEN || q.token === 'glpat-wrongwrongwrongwrong'))

    assert.deepEqual(csp, [], 'ошибок CSP нет')
  } finally {
    await app?.close().catch(() => undefined)
    await gl.close()
    await gh.close()
    assertSafe(dir)
    removeTmp(dir)
  }
})

// Сквозная проверка окна (Playwright _electron по собранному out/): импорт истории → поиск «отчёт» → транскрипт →
// превью Markdown → правка и сохранение .ps1 (BOM и CRLF байт в байт) → коммит во временном репозитории.
//   npm run e2e   (сначала собирает out/ в обычном варианте)
// Всё — во временной папке: журналы Claude Code из фикстур (EFPAT_CLAUDE_DIR, CLAUDE_CONFIG_DIR), данные приложения
// (EFPAT_DATA_DIR), рабочая область с git. Настоящие ~/.claude, ~/.codex и ~/.grok не трогаются (assertSafe).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { removeTmp } from './tmp'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from 'playwright'
import { ELECTRON } from './electronPath'
import { DOC_END } from './keys'

const ROOT = resolve(import.meta.dirname, '..')
const SID = '11111111-2222-4333-8444-555555555555'

/** Тесты работают только во временной папке — защита от случайного запуска на рабочих данных. */
function assertSafe(...paths: string[]): void {
  const tmp = realpathSync(tmpdir()).toLowerCase()
  for (const p of paths) if (!realpathSync(p).toLowerCase().startsWith(tmp)) throw new Error(`E2E: путь вне временной папки — ${p}`)
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

/** Журнал одной сессии Claude Code: запрос про отчёт и ответ. */
function writeFixtures(claude: string, ws: string): void {
  const proj = join(claude, 'projects', 'C--e2e-demo')
  mkdirSync(proj, { recursive: true })
  const t = Date.now() - 3_600_000
  const base = (dt: number) => ({ sessionId: SID, cwd: ws, version: '2.1.290', entrypoint: 'cli', gitBranch: 'main', timestamp: new Date(t + dt * 1000).toISOString(), userType: 'external' })
  const recs = [
    { type: 'user', uuid: 'a0000000-0000-4000-8000-000000000001', parentUuid: null, origin: { kind: 'human' }, message: { role: 'user', content: 'Сделай отчет по продажам за сентябрь' }, ...base(1) },
    {
      type: 'assistant',
      uuid: 'a0000000-0000-4000-8000-000000000002',
      message: { id: 'msg_e2e', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Готово: отчёт по продажам собран.' }], usage: { input_tokens: 5, output_tokens: 10, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
      ...base(2),
    },
    { type: 'ai-title', aiTitle: 'Отчёт по продажам', sessionId: SID },
  ]
  writeFileSync(join(proj, `${SID}.jsonl`), recs.map((r) => JSON.stringify(r)).join('\n') + '\n')
}

/** Рабочая область: README.md и скрипт PowerShell в UTF-8 с BOM и CRLF, под git. */
function writeWorkspace(ws: string): void {
  writeFileSync(join(ws, 'README.md'), '# Заголовок E2E\n\nТекст **превью**.\n')
  writeFileSync(join(ws, 'script.ps1'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('Write-Host "Привет"\r\n$x = 1\r\n', 'utf8')]))
  git(ws, 'init', '-q', '-b', 'main')
  git(ws, 'config', 'user.name', 'E2E')
  git(ws, 'config', 'user.email', 'e2e@example.invalid')
  git(ws, 'config', 'core.autocrlf', 'false')
  git(ws, 'add', '-A')
  git(ws, 'commit', '-q', '-m', 'Начало')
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

test('окно: история и поиск, превью, сохранение .ps1 байт в байт, коммит', { timeout: 240_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'efpat-e2e-'))
  const claude = join(dir, 'claude')
  const data = join(dir, 'data')
  const ws = join(dir, 'ws')
  for (const d of [claude, data, ws]) mkdirSync(d, { recursive: true })
  assertSafe(claude, data, ws)
  writeFixtures(claude, ws)
  writeWorkspace(ws)

  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE' && !k.startsWith('VSCODE_')) env[k] = v
  Object.assign(env, { EFPAT_DATA_DIR: data, EFPAT_CLAUDE_DIR: claude, CLAUDE_CONFIG_DIR: claude, EFPAT_NO_THROTTLE: '1' })

  let app: ElectronApplication | undefined
  const problems: string[] = []
  try {
    app = await _electron.launch({
      executablePath: ELECTRON,
      args: [join(ROOT, 'packages', 'app'), ws],
      env,
      timeout: 60_000,
    })
    const win: Page = await app.firstWindow()
    win.on('console', (m) => {
      if (m.type() === 'error' && /Content Security Policy/i.test(m.text())) problems.push(m.text())
    })
    await win.waitForSelector('.activitybar', { timeout: 60_000 })

    // 1) история проиндексирована → поиск «отчёт» находит «отчет» (ё = е, морфология) → транскрипт
    await until('индекс истории', () => win.evaluate(() => (window as any).__efpatDebug.historyCall('status')), (s: any) => s.msgs > 0, 60_000)
    await win.keyboard.press('ControlOrMeta+Shift+F')
    const input = win.locator('.search-input')
    await input.fill('отчёт')
    await input.press('Enter')
    const hit = win.locator('.result-hit').first()
    await hit.waitFor({ timeout: 30_000 })
    await hit.dblclick()
    await win.locator('.transcript-row', { hasText: 'продажам за сентябрь' }).first().waitFor({ timeout: 30_000 })
    // под транскриптом — поле ввода: сессию продолжают прямо здесь (без отправки — сети в тесте нет)
    await win.locator('.transcript-chat .composer-input').waitFor({ timeout: 15_000 })
    // поле свёрнуто, пока в нём нет курсора: ряд кнопок появляется по щелчку в поле
    assert.equal(await win.locator('.transcript-chat .composer-bar').isVisible(), false, 'свёрнутое поле — без ряда кнопок')
    await win.locator('.transcript-chat .composer-input').click()
    // «Упомянуть файл (@)»: список файлов папки сессии, выбранный файл вставляется в поле
    await win.locator('.transcript-chat .composer-bar .icon-btn').first().click()
    await win.locator('.qi-input').fill('README')
    await win.locator('.qi-row', { hasText: 'README.md' }).first().waitFor({ timeout: 30_000 })
    await win.keyboard.press('Enter')
    await until('упоминание файла в поле ввода', () => win.locator('.transcript-chat .composer-input').inputValue(), (v) => v.includes(`@${join(ws, 'README.md')}`), 10_000)
    await win.locator('.transcript-chat .composer-input').fill('')
    // у сессии Claude Code — кнопки «Handoff» и «Compact» с пирогом контекста (не нажимаем: сети в тесте нет)
    await win.locator('.transcript-chat .composer-handoff').waitFor({ timeout: 10_000 })
    await win.locator('.transcript-chat .composer-compact .ctx-pie').waitFor({ timeout: 10_000 })
    // модель и усилие выбираются до первой отправки: по умолчанию — модель сессии (из её журнала)
    const modelPick = win.locator('.transcript-chat-bar select[title="Модель"]')
    await until('модель сессии в шапке поля ввода', () => modelPick.locator('option:checked').textContent(), (s) => s === 'Модель сессии: opus-5-5', 10_000)
    await modelPick.selectOption('sonnet')
    await until('выбранная модель', () => modelPick.inputValue(), (v) => v === 'sonnet', 5_000)
    const effortPick = win.locator('.transcript-chat-bar select[title^="Усилие"]')
    await effortPick.selectOption('low')
    await until('выбранное усилие', () => effortPick.inputValue(), (v) => v === 'low', 5_000)

    // 1а) «Доверять папке…» (F3): профиль целиком и несуществующая папка — отказ до окна Windows с вопросом
    const trustFolder = (path: string) =>
      win.evaluate(async (p) => {
        const res = await (window as any).efpat.invoke('trust.folder', { path: p })
        return res.ok ? 'ok' : `${res.error.code}: ${res.error.message}`
      }, path)
    assert.match(await trustFolder(process.platform === 'win32' ? (process.env.USERPROFILE ?? 'C:\\Users\\nobody') : homedir()), /^TRUST_DENIED: .*профиль/)
    assert.match(await trustFolder(join(ws, 'нет-такой-папки')), /^NOT_FOUND: /)

    // 1б) вкладка «Терминал»: оболочка через ConPTY (node-pty) в папке рабочей области, команда и её вывод
    // (macOS — login-оболочка пользователя: приглашение у каждого своё, команда — POSIX)
    await win.evaluate((cwd) => (window as any).__efpatDebug.open('terminal', { termId: 'e2e-term', cwd }), ws)
    const termText = () => win.evaluate(() => [...document.querySelectorAll('.terminal-view')].find((x) => (x as HTMLElement).offsetParent)?.querySelector('.xterm-rows')?.textContent ?? '')
    const WIN = process.platform === 'win32'
    await until('приглашение оболочки', termText, (s) => (WIN ? /PS .*>/.test(s) : s.trim().length > 0), 30_000)
    await win.locator('.terminal-view').first().click()
    await win.keyboard.type(WIN ? 'Write-Output "efpat-e2e-$(2+3)"' : 'echo "efpat-e2e-$((2+3))"')
    await win.keyboard.press('Enter')
    await until('вывод команды в терминале', termText, (s) => s.includes('efpat-e2e-5'), 30_000)

    // 2) превью Markdown
    await win.evaluate((p) => (window as any).__efpatDebug.open('md-preview', { path: p }), join(ws, 'README.md'))
    await win.locator('.markdown-body h1', { hasText: 'Заголовок E2E' }).waitFor({ timeout: 30_000 })

    // 2б) превью HTML: «Выбрать элемент» → щелчок по заголовку внутри страницы (скрипт выбора подложен протоколом
    // превью) → текст для чата; открытых вкладок чата нет — в буфер обмена с подсказкой
    writeFileSync(join(ws, 'page.html'), '<!doctype html><html><body><h1 id="title">Итоги E2E</h1><p>Абзац</p></body></html>')
    await win.evaluate((p) => (window as any).__efpatDebug.open('file', { path: p, mode: 'preview' }), join(ws, 'page.html'))
    await win.locator('.html-pick-btn').click()
    await win.frameLocator('iframe.html-preview').locator('h1', { hasText: 'Итоги E2E' }).click()
    await win.locator('.toast', { hasText: 'Открытых чатов нет' }).waitFor({ timeout: 10_000 })

    // 3) правка .ps1 в Monaco и сохранение: BOM и CRLF сохраняются
    const ps1 = join(ws, 'script.ps1')
    await win.evaluate((p) => (window as any).__efpatDebug.open('file', { path: p }), ps1)
    const lines = win.locator('.monaco-editor .view-lines').first()
    await lines.waitFor({ timeout: 30_000 })
    await lines.click()
    await win.keyboard.press(DOC_END)
    await win.keyboard.press('Enter')
    await win.keyboard.type('# правка e2e')
    await win.keyboard.press('ControlOrMeta+S')
    const bytes = await until('сохранение .ps1', async () => readFileSync(ps1), (b) => b.toString('utf8').includes('# правка e2e'))
    assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'BOM на месте')
    const text = bytes.subarray(3).toString('utf8')
    assert.ok(!/(^|[^\r])\n/.test(text), 'все переводы строк — CRLF')
    assert.ok(text.includes('Write-Host "Привет"\r\n'), 'кириллица и CRLF исходных строк не тронуты')

    // 4) коммит из панели Git: «В индексе пусто» → «Да, всё»
    await win.locator('.activity-item[title*="Git"]').first().click()
    const msg = win.locator('.git-message')
    await msg.waitFor({ timeout: 30_000 })
    // статус обновляется по событию наблюдателя — дождаться, пока панель увидит правку
    await until(
      'изменение в панели Git',
      () => win.evaluate(() => (window as any).__efpatDebug.git.getState().repos.map((r: any) => r.status?.changes?.length ?? 0)),
      (n: number[]) => n.some((x) => x > 0),
    )
    await msg.fill('E2E: правка скрипта')
    await win.locator('.git-commit-btn').click()
    const yes = win.locator('.dialog-buttons button', { hasText: 'Да, всё' })
    await yes.waitFor({ timeout: 15_000 }).catch(async (e) => {
      const toasts = await win.locator('.toast-text').allTextContents()
      throw new Error(`E2E: нет диалога «В индексе пусто»; уведомления: ${toasts.join(' | ')}; ${(e as Error).message}`)
    })
    await yes.click()
    await until('коммит в репозитории', async () => git(ws, 'log', '-1', '--format=%s'), (s) => s === 'E2E: правка скрипта')
    assert.equal(git(ws, 'status', '--porcelain'), '', 'рабочая копия чистая после коммита')

    // рабочее дерево чата («Новый чат в отдельной ветке»): ветка от HEAD в соседней папке <репо>.worktrees,
    // основная папка не тронута; удалить можно только такое дерево; ветка удаляется, раз она слита
    type Env<T> = { ok: boolean; value?: T; error?: { message: string } }
    const call = <T>(channel: string, req: unknown) => win.evaluate(([c, r]) => (window as any).efpat.invoke(c, r), [channel, req] as const) as Promise<Env<T>>
    const wt = await call<{ path: string; branch: string }>('git.worktreeAdd', { root: ws, branch: 'claude/e2e-wt' })
    assert.ok(wt.ok, wt.error?.message)
    assert.ok(wt.value!.path.toLowerCase().startsWith(`${ws}.worktrees`.toLowerCase()), wt.value!.path)
    assert.ok(existsSync(join(wt.value!.path, 'README.md')), 'файлы в рабочем дереве')
    assert.match(git(ws, 'worktree', 'list'), /claude\/e2e-wt/)
    assert.equal(git(ws, 'status', '--porcelain'), '', 'основная папка не тронута')
    assert.equal((await call('git.worktreeAdd', { root: ws, branch: '-x' })).ok, false, 'имя ветки с «-» отклонено')
    assert.equal((await call('git.worktreeRemove', { root: ws, path: ws })).ok, false, 'удалить можно только рабочее дерево чата')
    const rm = await call<{ branchDeleted: boolean }>('git.worktreeRemove', { root: ws, path: wt.value!.path, deleteBranch: 'claude/e2e-wt' })
    assert.ok(rm.ok && rm.value?.branchDeleted, rm.error?.message)
    assert.equal(existsSync(wt.value!.path), false)

    assert.deepEqual(problems, [], 'нарушений CSP нет')
  } finally {
    await app?.close().catch(() => undefined)
    assertSafe(dir)
    removeTmp(dir)
  }
})

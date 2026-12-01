// первым: язык интерфейса (EFPAT_LANG) — до модулей со строками и до утилит, которым он передаётся окружением
import './lang-env'
import { app, BrowserWindow, dialog, MessageChannelMain, nativeTheme, net, Notification, safeStorage, screen, shell } from 'electron'
import { spawn } from 'node:child_process'
import { existsSync, rmSync, statSync } from 'node:fs'
import { readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { vpnLostText, type AppSettings, type VpnState } from '@efpat/shared'
import { t } from '@efpat/shared/i18n'
import enginePath from '../engine-host/index?modulePath'
import historyPath from '../history-host/index?modulePath'
import statsWorkerPath from '../history-host/stats.worker?modulePath'
import watcherPath from '../watcher-host/index?modulePath'
import terminalPath from '../terminal-host/index?modulePath'
import { applyAppPaths, resolveAppPaths } from './paths'
import { handleAppProtocol, handlePreviewProtocol, registerSchemes } from './protocols'
import { FileService, PreviewRegistry } from './files'
import { GitService } from './git'
import { APP_ORIGIN, hardenSession, hardenWebContents, isAppUrl, openExternalSafe } from './security'
import { applyProxy } from './proxy'
import { initLog, log } from './log'
import { startUtility, type UtilityHandle } from './utility'
import { SettingsService } from './settings'
import { WorkspaceService } from './workspaces'
import { createIpcRouter, pushTo } from './ipc'
import { AccountStore } from './accounts'
import { checkHosts } from './netcheck'
import { VpnMonitor } from './vpn'
import { WatchService } from './watcher'
import { appIconImage, syncShortcutIcons } from './appIcon'
import { TrustStore } from './trust'
import { readProjectPrompts } from './prompts'
import { ForgeStore } from './forgeStore'
import { ForgeService, type CommentConfirm, type MergeConfirm } from './forge'
import { loadWindowState, saveWindowState } from './windowState'
import { isBlockedPath } from '@efpat/shared/dangerousPath'
import { forbiddenFolder } from '@efpat/shared/forbiddenFolder'
import { isRunnable, openDecision, showBidi } from './openPolicy'
import { exeName, IS_MAC, IS_WIN } from './platform'
import { importLoginShellEnv } from './shellEnv'
import { installMacMenu } from './appMenu'

const devUrl = process.env.ELECTRON_RENDERER_URL
const devOrigin = devUrl ? new URL(devUrl).origin : undefined

registerSchemes()
// папки данных — до блокировки единственного экземпляра: замок лежит в userData, и запуск с EFPAT_DATA_DIR
// (проверки, run-debug) не должен считаться вторым экземпляром рабочего приложения и менять в нём рабочую область
const paths = resolveAppPaths()
applyAppPaths(paths)
if (!app.requestSingleInstanceLock()) {
  app.quit()
  process.exit(0)
}
// AppUserModelID: по нему Windows собирает кнопки на панели задач и подписывает уведомления. Проверочные запуски
// (out/ через electron.exe, сборка с отдельной папкой данных) — со своим ID: иначе их окна попадали в группу
// установленного приложения, и 21.10.2026 на его кнопке оказался значок Electron.
// В macOS такого метода нет (вызов уронил бы запуск).
if (IS_WIN) app.setAppUserModelId(app.isPackaged && !process.env.EFPAT_DATA_DIR ? 'com.aicodelab.desktop' : 'com.aicodelab.desktop.dev')
// macOS: safeStorage хранит ключ в Связке ключей. Проверочные запуски (EFPAT_DATA_DIR: e2e, run-debug) — с поддельной
// связкой в памяти, чтобы не писать в настоящую связку пользователя.
if (IS_MAC && process.env.EFPAT_DATA_DIR) app.commandLine.appendSwitch('use-mock-keychain')
// macOS: окно, перекрытое другими, Chromium считает невидимым и не даёт ему кадров (requestAnimationFrame стоит) —
// backgroundThrottling этого не снимает. Проверки (e2e, run-debug: EFPAT_NO_THROTTLE) идут за чужими окнами.
if (IS_MAC && process.env.EFPAT_NO_THROTTLE === '1') {
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
  app.commandLine.appendSwitch('disable-renderer-backgrounding')
}

initLog(paths.logs)
hardenWebContents(devOrigin)

const settings = new SettingsService(paths.config)
const workspaces = new WorkspaceService(paths.config)
const FALLBACK_ENCODING = { 'windows-1251': 'windows1251', 'windows-1252': 'windows1252', 'utf-8': 'utf8' } as const
// fs.watch — только в утилите watcher: событие из облачной папки вешает поток наблюдения (см. watcher-host)
const watcher = new WatchService()
const files = new FileService(
  () => settings.get().files.exclude,
  () => FALLBACK_ENCODING[settings.get().files.nonUtf8Default],
  paths.backups,
  watcher,
)
const previews = new PreviewRegistry()
/** e2e и пробы: что «выберут» окна выбора файла, по очереди (только с EFPAT_DATA_DIR) */
const e2ePickedFiles = (process.env.EFPAT_E2E_PICK_FILES ?? '').split(';').filter(Boolean)
const trust = new TrustStore(paths.config)
const git = new GitService(() => FALLBACK_ENCODING[settings.get().files.nonUtf8Default], watcher, trust)
let mainWindow: BrowserWindow | null = null
/** выход по-настоящему: меню, ⌘Q, конец сеанса — крестик в macOS тогда не прячет окно */
let quitting = false
let sessionEnding = false
/** Показать окно из уведомления, меню, второго запуска. */
function showWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (!mainWindow.isVisible()) mainWindow.show()
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.focus()
}

/** Окно видно и в фокусе: о запуске скажет само окно (тост). */
const windowAttended = () => !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized() && mainWindow.isFocused()

/** Уведомления «чат ждёт ответа» (window.attention): последнее по чату и все за последнюю минуту. */
const attentionShown = new Map<string, number>()
const attentionRecent: number[] = []

/** Уведомления Windows живут, пока на них можно щёлкнуть: без ссылки сборщик мусора убирает и обработчик. */
const shownNotes = new Set<Notification>()

/** Уведомление Windows; не показалось (нет ярлыка с AppUserModelId и т.п.) — только запись в журнале. */
function osNotice(title: string, body: string, onClick: () => void): void {
  // e2e: уведомления не всплывают на рабочем столе того, кто гоняет тесты (только с отдельной папкой данных)
  if (process.env.EFPAT_DATA_DIR && process.env.EFPAT_NO_OS_NOTICE === '1') return
  if (!Notification.isSupported()) {
    log.warn('уведомления Windows не поддерживаются')
    return
  }
  const note = new Notification({ title, body, silent: false })
  shownNotes.add(note)
  const drop = () => shownNotes.delete(note)
  note.on('click', () => {
    drop()
    onClick()
  })
  note.on('close', drop)
  note.on('failed', (_e, error) => {
    drop()
    log.warn(`уведомление Windows не показано: ${error}`)
  })
  note.show()
  setTimeout(drop, 10 * 60_000).unref?.()
}

/** «Работать только при подключённом VPN»: проверка внутренней сети (vpn.ts); состояние — утилитам и окну. */
let vpn: VpnMonitor | undefined
const vpnWire = () => {
  const s = vpn?.current()
  return { required: s?.required ?? false, up: s?.up ?? true }
}

function onVpnChanged(next: VpnState, prev: VpnState): void {
  const wire = { required: next.required, up: next.up }
  void engine?.rpc().call('vpn.set', wire).catch(() => undefined)
  pushTo(mainWindow, 'vpn.changed', next)
  if (!next.required) return
  if (prev.up && !next.up) osNotice(t('VPN отключился'), vpnLostText(), () => showWindow())
  else if (!prev.up && next.up && !windowAttended()) osNotice(t('VPN подключён'), t('Запросы к моделям снова отправляются.'), () => showWindow())
}

let accounts: AccountStore
let engine: UtilityHandle | undefined
let history: UtilityHandle | undefined
let watcherUtil: UtilityHandle | undefined
let terminal: UtilityHandle | undefined
/** внешние Git-серверы (GitLab, GitHub): подключения и API; токены не покидают main */
let forge: ForgeService | undefined

/** Папка из командной строки: `AICodeLab.exe C:\путь` открывает её как рабочую область. */
function folderFromArgv(argv: string[]): string | undefined {
  for (const a of argv.slice(1)) {
    if (a.startsWith('-')) continue
    const abs = resolve(a)
    try {
      if (existsSync(abs) && statSync(abs).isDirectory() && abs !== resolve(app.getAppPath())) return abs
    } catch {
      // не путь
    }
  }
  return undefined
}

/**
 * Цвета кнопок окна задаёт стиль оформления в окне (IPC window.setOverlay). До его первого сообщения — цвета
 * Modern; потом смена nativeTheme (светлая/тёмная, тема Windows) повторяет присланные, а не возвращает Modern.
 */
let overlay: { color: string; symbolColor: string } | null = null

function overlayColors(): { color: string; symbolColor: string } {
  if (overlay) return overlay
  const dark = nativeTheme.shouldUseDarkColors
  return dark ? { color: '#181818', symbolColor: '#cccccc' } : { color: '#f8f8f8', symbolColor: '#3b3b3b' }
}

/** Канал окно ↔ утилита (engine, history): вызовы и потоки событий идут мимо main. */
function connectUtilityPort(win: BrowserWindow, util: UtilityHandle | undefined, name: string): void {
  if (!util) return
  void util.ready().then(() => {
    if (win.isDestroyed()) return
    const { port1, port2 } = new MessageChannelMain()
    util.postPort({ type: 'window-port' }, port1)
    win.webContents.postMessage('efpat:port', name, [port2])
  })
}

/** node-pty — не в бандле: папка пакета (готовая сборка ConPTY / darwin), в установленном приложении — resources\node-pty. */
function nodePtyPath(): string {
  return app.isPackaged ? join(process.resourcesPath, 'node-pty') : resolve(app.getAppPath(), '..', '..', 'node_modules', 'node-pty')
}

/** claude из пакета Agent SDK своей платформы: claude.exe (win32-x64) или claude (darwin-arm64). */
function claudeExePath(): string {
  const exe = exeName('claude')
  return app.isPackaged
    ? join(process.resourcesPath, 'claude', exe)
    : resolve(app.getAppPath(), '..', '..', 'node_modules', '@anthropic-ai', `claude-agent-sdk-${process.platform}-${process.arch}`, exe)
}

/** Кнопки окна: в Windows — свои цвета поверх заголовка (titleBarOverlay); в macOS — «светофор», цвета не задаются. */
function setOverlay(win: BrowserWindow | null, colors: { color: string; symbolColor: string }): void {
  if (IS_MAC || !win || win.isDestroyed()) return
  win.setTitleBarOverlay({ ...colors, height: 35 })
}

function createWindow(): BrowserWindow {
  const min = { width: 820, height: 520 }
  // размер, положение и «развёрнуто» — как при прошлом закрытии; окно вне всех экранов — по умолчанию (windowState.ts)
  const saved = loadWindowState(paths.config, screen.getAllDisplays().map((d) => d.workArea), min)
  const win = new BrowserWindow({
    ...(saved?.bounds ?? { width: 1440, height: 900 }),
    minWidth: min.width,
    minHeight: min.height,
    show: false,
    title: 'AI Code Lab',
    // в сборке иконку окна Windows берёт из exe; в dev — из build/ (в macOS у окна своей иконки нет — она у приложения)
    icon: devUrl && !IS_MAC ? join(import.meta.dirname, '../../build/icon.ico') : undefined,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1f1f1f' : '#ffffff',
    ...(IS_MAC
      ? // «светофор» в полосе заголовка высотой 35 px, место под него оставляет CSS (data-os)
        { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 12, y: 11 } }
      : { titleBarStyle: 'hidden' as const, titleBarOverlay: { ...overlayColors(), height: 35 } }),
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
      // только для проверок через CDP: окно за VS Code не замирает (run-debug.mjs)
      backgroundThrottling: process.env.EFPAT_NO_THROTTLE !== '1',
    },
  })
  win.once('ready-to-show', () => {
    win.webContents.setZoomLevel(settings.get().ui.zoomLevel)
    if (saved?.maximized) win.maximize()
    win.show()
  })
  // запоминаем обычный размер (getNormalBounds — и у развёрнутого окна) и «развёрнуто»; свёрнутое не пишем —
  // иначе приложение стартовало бы свёрнутым
  let stateTimer: NodeJS.Timeout | undefined
  const rememberState = () => {
    clearTimeout(stateTimer)
    if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return
    try {
      saveWindowState(paths.config, { bounds: win.getNormalBounds(), maximized: win.isMaximized() })
    } catch (e) {
      log.warn(`размер окна не записан: ${(e as Error).message}`)
    }
  }
  const rememberSoon = () => {
    clearTimeout(stateTimer)
    stateTimer = setTimeout(rememberState, 500)
  }
  win.on('resize', rememberSoon)
  win.on('move', rememberSoon)
  win.on('maximize', rememberSoon)
  win.on('unmaximize', rememberSoon)
  win.on('close', rememberState)
  // мигание на панели задач (чат ждёт ответа) — до возврата в окно
  win.on('focus', () => win.flashFrame(false))
  // macOS: как принято — красная кнопка прячет окно, приложение остаётся в Dock (щелчок по значку вернёт окно),
  // выход — ⌘Q или «Выход» в меню
  win.on('close', (e) => {
    if (quitting || sessionEnding || !IS_MAC) return
    e.preventDefault()
    win.hide()
  })
  // конец сеанса Windows: окно закрывается по-настоящему, иначе оно держало бы выход из системы
  win.on('session-end', () => {
    sessionEnding = true
  })
  win.webContents.on('zoom-changed', (_e, direction) => {
    const level = Math.max(-3, Math.min(5, win.webContents.getZoomLevel() + (direction === 'in' ? 0.5 : -0.5)))
    win.webContents.setZoomLevel(level)
    settings.update({ ui: { zoomLevel: level } })
  })
  // после каждой загрузки окна (в т.ч. перезагрузки) — свежие каналы к утилитам
  win.webContents.on('did-finish-load', () => {
    connectUtilityPort(win, engine, 'engine')
    connectUtilityPort(win, history, 'history')
    connectUtilityPort(win, terminal, 'terminal')
  })
  // язык и ОС окна — в адресе: shared/i18n и renderer/platform читают их при загрузке, до строк уровня модуля
  const q = `?lang=${process.env.EFPAT_LANG === 'en' ? 'en' : 'ru'}&os=${process.platform}`
  if (devUrl) void win.loadURL(`${devUrl}${q}`)
  else void win.loadURL(`${APP_ORIGIN}/index.html${q}`)
  return win
}

function openTerminal(cwd: string): void {
  if (IS_MAC) {
    // Terminal.app в этой папке: путь абсолютный (с «/» — не примут за ключ), отдельным аргументом, без оболочки
    const t = spawn('/usr/bin/open', ['-a', 'Terminal', resolve(cwd)], { detached: true, stdio: 'ignore' })
    t.on('error', (e) => log.warn(`терминал не открылся: ${e.message}`))
    t.unref()
    return
  }
  // папка — только в cwd, не в командной строке: wt.exe делит её на подкоманды по «;»,
  // а cmd и PowerShell по-своему понимают кавычки и %VAR%
  const opts = { cwd, detached: true, stdio: 'ignore' as const, windowsHide: false }
  const sys = join(process.env.SystemRoot || 'C:\\Windows', 'System32')
  const wtExe = join(process.env.LOCALAPPDATA || join(app.getPath('home'), 'AppData', 'Local'), 'Microsoft', 'WindowsApps', 'wt.exe')
  const wt = spawn(wtExe, ['-d', '.'], opts)
  wt.on('error', () => {
    // «start» открывает новое окно консоли; пустой первый аргумент — заголовок окна
    const ps = spawn(join(sys, 'cmd.exe'), ['/c', 'start', '', join(sys, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), '-NoExit'], opts)
    ps.on('error', (e) => log.warn(`терминал не открылся: ${e.message}`))
    ps.unref()
  })
  wt.unref()
}

/** сетевые пути вне рабочей области приложение само не трогает: Windows отдаёт хосту хеш учётки */
function denyNetwork(path: string): void {
  if (!isBlockedPath(path, workspaces.getCurrent()?.folders ?? [])) return
  throw Object.assign(new Error(t('Сетевой путь вне рабочей области не открывается: {path}', { path: showBidi(path) })), { code: 'OPEN_DENIED' })
}

/**
 * Путь от окна для открытия вне приложения — только полный (в Windows — с буквой диска или сетевой): относительный
 * main разрешил бы от своей рабочей папки, то есть открыл бы не тот файл.
 */
function fullPath(path: string): string {
  const full = process.platform === 'win32' ? /^([A-Za-z]:[\\/]|[\\/]{2}[^\\/])/.test(path) : isAbsolute(path)
  if (!full) throw Object.assign(new Error(t('Файл не найден: {path}', { path: showBidi(path) })), { code: 'NOT_FOUND' })
  return resolve(path)
}

/**
 * «Открыть с помощью…»: системное окно выбора программы — файл ничем не открывается, пока человек сам не выберет
 * чем. Сетевой путь вне рабочей области — отказ, как у «Открыть во внешней программе».
 */
async function openWith(path: string): Promise<void> {
  denyNetwork(path)
  // только существующий файл и без управляющих символов: путь уходит в командную строку дословно
  const isFile = !/[\u0000-\u001f"]/.test(path) && (await stat(path).then((s) => s.isFile(), () => false))
  if (!isFile) throw Object.assign(new Error(t('Файл не найден: {path}', { path: showBidi(path) })), { code: 'NOT_FOUND' })
  if (process.platform !== 'win32') return shell.showItemInFolder(path)
  // имя файла rundll32 берёт остатком командной строки как есть: кавычки, которые Node ставит вокруг пути с
  // пробелом, стали бы частью имени — поэтому аргументы дословно. Оболочки нет; рабочая папка — System32, чтобы
  // shell32.dll не искался в папке приложения или проекта
  const sys = join(process.env.SystemRoot || 'C:\\Windows', 'System32')
  const child = spawn(join(sys, 'rundll32.exe'), ['shell32.dll,OpenAs_RunDLL', path], { cwd: sys, detached: true, stdio: 'ignore', windowsVerbatimArguments: true })
  child.on('error', (e) => log.warn(`«открыть с помощью» не открылось: ${e.message}`))
  child.unref()
}

/**
 * «Открыть во внешней программе»: исполняемое и чужое — только после вопроса с полным путём. `untrusted` — открыть
 * просит ссылка из ответа модели или чужого документа: без вопроса тогда открывается только то, что внешняя
 * программа лишь показывает (openPolicy.ts).
 */
async function openExternalFile(path: string, win: BrowserWindow | null, untrusted: boolean): Promise<void> {
  const folders = workspaces.getCurrent()?.folders ?? []
  const office = { mode: settings.get().chat.officeLinks, trusted: trust.isTrusted(dirname(path)) }
  // macOS: файл с правом на запуск Finder исполняет (в Терминале), какое бы ни было расширение
  const st = IS_MAC ? statSync(path, { throwIfNoEntry: false }) : undefined
  const executable = !!st?.isFile() && (st.mode & 0o111) !== 0
  const decision = openDecision(path, folders, undefined, { untrusted, office, executable })
  if (decision === 'deny-network') denyNetwork(path)
  if (decision === 'ask') {
    const runnable = isRunnable(path) || executable
    // в рабочей области и не программа: спрашиваем, потому что тип не из тех, что только показывают, или это секрет
    const byType = !runnable && openDecision(path, folders) === 'open'
    // спросили только из-за правила для документов Office (настройка chat.officeLinks)
    const byOffice = byType && openDecision(path, folders, undefined, { untrusted, office: { mode: 'open', trusted: true } }) === 'open'
    const shown = showBidi(path)
    const detail = [
      t('Путь: {path}', { path: shown }),
      t('Тип: {ext}', { ext: extname(path) || t('без расширения') }),
      shown !== path ? t('В имени есть невидимые символы смены направления письма — расширение может выглядеть иначе, чем на самом деле.') : '',
      byOffice ? t('Не спрашивать — «Настройки» → «Чат» → «Документы Office по ссылке».') : '',
    ]
      .filter(Boolean)
      .join('\n')
    const options = {
      type: 'warning' as const,
      title: t('Открыть во внешней программе'),
      message: runnable
        ? IS_MAC
          ? t('Это программа или сценарий: macOS запустит файл, а не покажет его.')
          : t('Это программа или сценарий: Windows запустит файл, а не покажет его.')
        : byOffice
          ? t('Документ Office может сам загрузить из сети внешний шаблон или связанные файлы. Откройте, если доверяете источнику.')
          : byType
            ? t('Внешняя программа может не только показать этот файл: в таких бывают макросы, сценарии или секреты.')
          : t('Файл лежит вне рабочей области.'),
      detail,
      buttons: [IS_MAC ? t('Показать в Finder') : t('Показать в Проводнике'), runnable ? t('Запустить') : t('Открыть'), t('Отмена')],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    }
    const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options)
    if (response === 0) return shell.showItemInFolder(path)
    if (response !== 1) return
    log.info(`открыть во внешней программе после вопроса: ${path}`)
  }
  const err = await shell.openPath(path)
  if (err) throw Object.assign(new Error(err), { code: 'OPEN_FAILED' })
}

/**
 * «Доверять папке…» под предупреждением чата (F3): вопрос — окном Windows, его не подделать текстом из ленты.
 * Корень диска, весь профиль, системные и сетевые папки — отказ: доверие действует и на все вложенные.
 */
async function trustChatFolder(path: string, win: BrowserWindow | null): Promise<{ trusted: boolean }> {
  const full = resolve(path)
  const isDir = isAbsolute(path) && (await stat(full).then((s) => s.isDirectory(), () => false))
  if (!isDir) throw Object.assign(new Error(t('Папка не найдена: {path}', { path: showBidi(full) })), { code: 'NOT_FOUND' })
  // junction из обычной папки в системную — тоже отказ
  const why = forbiddenFolder(full) ?? forbiddenFolder(await realpath(full).catch(() => full))
  if (why) throw Object.assign(new Error(t('Доверенной эту папку не отметить: {why}.', { why })), { code: 'TRUST_DENIED' })
  if (trust.isTrusted(full)) return { trusted: true }
  const options = {
    type: 'warning' as const,
    title: t('Доверять папке'),
    message: t('Доверять папке {path}?', { path: showBidi(full) }),
    detail: t('Агент в этой папке и во вложенных будет загружать файлы проекта: CLAUDE.md, .claude/settings.json (хуки — команды, которые запускаются сами, env и разрешения) и MCP-серверы из .mcp.json. Доверяйте своим проектам, а не скачанным репозиториям. Отменить доверие — убрать путь из trust.json в папке настроек.'),
    buttons: [t('Доверять'), t('Отмена')],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  }
  const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options)
  if (response !== 0) return { trusted: false }
  trust.trust(full)
  log.info(`папка чата отмечена доверенной: ${full}`)
  return { trusted: true }
}

/**
 * «Слить» запрос на внешнем сервере — вопрос окном Windows: проект, номер, ветки, коммит, способ, удаление ветки.
 * Заголовок запроса пишет кто угодно — он идёт с обезвреженными символами направления письма и обрезан.
 */
const confirmMerge: MergeConfirm = async ({ project, mr, method, removeSource, server, kind }) => {
  const ref = `${kind === 'github' ? '#' : '!'}${mr.number}`
  const methodText = method === 'squash' ? t('одним коммитом (squash)') : method === 'rebase' ? t('перебазированием (rebase)') : t('коммитом слияния (merge)')
  const options = {
    type: 'warning' as const,
    title: t('Слить запрос на сервере'),
    message: t('Слить {ref} в ветку {target}?', { ref, target: showBidi(mr.target) }),
    detail: [
      t('Проект: {project} ({server})', { project, server }),
      t('Запрос: {title}', { title: showBidi(mr.title).slice(0, 200) }),
      t('Ветки: {source} → {target}', { source: showBidi(mr.source), target: showBidi(mr.target) }),
      t('Последний коммит: {sha}', { sha: mr.headSha.slice(0, 12) }),
      t('Способ: {method}', { method: methodText }),
      removeSource ? t('Ветка {source} будет удалена', { source: showBidi(mr.source) }) : t('Ветка {source} останется', { source: showBidi(mr.source) }),
    ].join('\n'),
    buttons: [t('Слить'), t('Отмена')],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  }
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
  const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options)
  return response === 0
}

/**
 * Комментарий к строке диффа на внешнем сервере — вопрос окном Windows: проект, запрос, файл и строка, начало текста.
 * Текст пишет сам пользователь, путь и заголовок — с сервера: всё с обезвреженными символами направления и обрезано.
 */
const confirmComment: CommentConfirm = async ({ project, mr, path, line, side, body, server, kind }) => {
  const ref = `${kind === 'github' ? '#' : '!'}${mr.number}`
  const options = {
    type: 'question' as const,
    title: t('Комментарий на сервере'),
    message: t('Оставить комментарий к строке {line} файла {path} в {ref}?', { line, path: showBidi(path).slice(0, 200), ref }),
    detail: [
      t('Проект: {project} ({server})', { project, server }),
      t('Запрос: {title}', { title: showBidi(mr.title).slice(0, 200) }),
      side === 'old' ? t('Строка удалённой версии') : t('Строка новой версии'),
      '',
      showBidi(body).slice(0, 600) + (body.length > 600 ? '…' : ''),
    ].join('\n'),
    buttons: [t('Отправить'), t('Отмена')],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  }
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
  const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options)
  return response === 0
}

/** Сервис Git-серверов: создаётся при старте (до регистрации каналов). */
function forgeOf(): ForgeService {
  if (!forge) throw Object.assign(new Error(t('Модуль Git-серверов ещё не запущен')), { code: 'NOT_READY' })
  return forge
}

function registerIpc(): void {
  const { handle } = createIpcRouter((url) => isAppUrl(url, devOrigin))

  handle('app.info', () => ({
    versions: {
      app: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
    },
    paths: { config: paths.config, local: paths.local, home: app.getPath('home') },
    platform: process.platform,
    dev: !!devUrl,
  }))
  handle('settings.get', () => settings.get())
  handle('settings.update', (patch) => settings.update(patch))
  handle('workspace.current', () => workspaces.getCurrent())
  handle('workspace.recent', () => workspaces.getRecent())
  handle('workspace.open', (req) => workspaces.open(req.folders))
  handle('workspace.pickFolders', async (req) => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      title: req.add ? t('Добавить папку в рабочую область') : t('Открыть папку'),
      properties: ['openDirectory', 'multiSelections'],
    })
    if (res.canceled || !res.filePaths.length) return null
    return req.add ? workspaces.addFolders(res.filePaths) : workspaces.open(res.filePaths)
  })
  handle('workspace.removeFolder', (req) => workspaces.removeFolder(req.folder))
  handle('layout.load', (req) => workspaces.loadLayout(req.workspaceId))
  handle('layout.save', (req) => workspaces.saveLayout(req.workspaceId, req.data))
  handle('window.zoom', (req, sender) => {
    const level = req.reset ? 0 : Math.max(-3, Math.min(5, sender.getZoomLevel() + (req.delta ?? 0)))
    sender.setZoomLevel(level)
    settings.update({ ui: { zoomLevel: level } })
    return level
  })
  handle('window.reload', (_req, sender) => sender.reload())
  handle('window.toggleDevTools', (_req, sender) => sender.toggleDevTools())
  handle('window.setOverlay', (req) => {
    overlay = { color: req.color, symbolColor: req.symbolColor }
    setOverlay(mainWindow, overlay)
  })
  handle('window.flash', (req, sender) => {
    const w = BrowserWindow.fromWebContents(sender)
    if (!w || (req.on && w.isFocused())) return
    if (req.on) log.info('окно в фоне, чат ждёт — мигание на панели задач')
    w.flashFrame(req.on)
  })
  // чат ждёт человека, а окно свёрнуто или под другими: уведомление Windows (или трея), щелчок — вкладка этого чата
  // текст запроса пишет модель: без управляющих символов и символов направления письма, с меткой приложения в начале
  // (не выдать за системное); не чаще раза в 30 с на чат и пяти в минуту на всё приложение
  handle('window.attention', (req) => {
    if (windowAttended()) return
    const now = Date.now()
    if (now - (attentionShown.get(req.chatId) ?? 0) < 30_000) return
    attentionRecent.splice(0, attentionRecent.length, ...attentionRecent.filter((t) => now - t < 60_000))
    if (attentionRecent.length >= 5) return
    attentionShown.set(req.chatId, now)
    attentionRecent.push(now)
    const clean = (s: string) => s.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').replace(/\s+/g, ' ').trim()
    log.info('окно не на виду, чат ждёт ответа — уведомление Windows')
    osNotice(`AI Code Lab: ${clean(req.title)}`, clean(req.body), () => {
      showWindow()
      pushTo(mainWindow, 'chat.reveal', { chatId: req.chatId })
    })
  })
  handle('window.edit', (req, sender) => {
    sender[req.action]()
  })
  handle('app.quit', () => app.quit())
  // смена языка: перезапуск целиком (main и утилиты знают язык с запуска); штатный выход закрывает агентов
  handle('app.relaunch', () => {
    app.relaunch()
    app.quit()
  })
  handle('app.openLogs', async () => {
    await shell.openPath(paths.logs)
  })
  handle('fs.listDir', (req) => files.listDir(req.path, req.root))
  handle('fs.readText', (req) => files.readText(req.path, req.encoding))
  handle('fs.writeText', (req) => files.writeText(req))
  handle('fs.stat', (req) => files.stat(req.path))
  handle('fs.create', (req) => files.create(req.path, req.kind))
  handle('fs.rename', (req) => files.rename(req.from, req.to))
  handle('fs.trash', (req) => files.trash(req.path))
  handle('fs.index', (req) => files.getIndex(req.refresh, req.root))
  // строгая проверка — по умолчанию: новый вызов без `trusted` не откроет лишнего
  handle('fs.openExternal', (req, sender) => openExternalFile(fullPath(req.path), BrowserWindow.fromWebContents(sender), req.trusted !== true))
  handle('fs.openWith', (req) => openWith(fullPath(req.path)))
  handle('preview.register', (req) => previews.register(req.root, req.allowExternal))
  handle('git.repos', (req) => git.list(req.refresh))
  handle('git.status', (req) => git.status(req.root))
  handle('git.stage', (req) => git.stage(req.root, req.paths))
  handle('git.unstage', (req) => git.unstage(req.root, req.paths))
  handle('git.discard', (req) => git.discard(req.root, req.paths, req.untracked))
  handle('git.commit', (req) => git.commit(req.root, req))
  handle('git.lastMessage', (req) => git.lastMessage(req.root))
  handle('git.show', (req) => git.show(req.root, req.ref, req.path))
  handle('git.log', (req) => git.log(req.root, req))
  handle('git.commitFiles', (req) => git.commitFiles(req.root, req.hash))
  handle('git.branches', (req) => git.branches(req.root))
  handle('git.checkout', (req) => git.checkout(req.root, req))
  handle('git.sync', (req) => git.sync(req.root, req.op, req.opId))
  handle('git.cancel', (req) => git.cancel(req.opId))
  handle('git.stagedDiff', (req) => git.stagedDiff(req.root))
  handle('git.trust', (req) => git.setTrusted(req.root))
  handle('git.worktreeAdd', (req) => git.worktreeAdd(req.root, req.branch, { e2e: !!process.env.EFPAT_DATA_DIR }))
  handle('git.worktreeRemove', (req) => git.worktreeRemove(req.root, req.path, req.deleteBranch))
  // e2e: клон из локального bare (file://) — только с отдельной папкой данных и флагом
  handle('git.clone', (req) => git.clone(req, { e2e: !!process.env.EFPAT_DATA_DIR && process.env.EFPAT_E2E_FORGE === '1' }))
  // внешние Git-серверы
  handle('forge.connections.list', () => forgeOf().list())
  handle('forge.connections.save', (req) => forgeOf().save(req))
  handle('forge.connections.test', (req) => forgeOf().test(req.id))
  handle('forge.connections.remove', (req) => forgeOf().remove(req.id))
  handle('forge.projects', (req) => forgeOf().projects(req.conn, req.search, req.page))
  handle('forge.project', (req) => forgeOf().projectInfo(req.conn, req.project, req.refresh))
  handle('forge.mrs', (req) => forgeOf().mrs(req.conn, req.project, { state: req.state, scope: req.scope, search: req.search, page: req.page }, req.refresh))
  handle('forge.mr', (req) => forgeOf().mr(req.conn, req.project, req.number, req.refresh))
  handle('forge.mr.notes', (req) => forgeOf().notes(req.conn, req.project, req.number))
  handle('forge.mr.addNote', (req) => forgeOf().addNote(req.conn, req.project, req.number, req.body))
  handle('forge.mr.addLineNote', (req) => {
    const { conn, project, number, ...q } = req
    return forgeOf().addLineNote(conn, project, number, q)
  })
  handle('forge.mr.files', (req) => forgeOf().files(req.conn, req.project, req.number))
  handle('forge.mr.merge', (req) => forgeOf().merge(req.conn, req.project, req.number, req.sha, req.method, req.removeSource))
  handle('forge.file', (req) => forgeOf().file(req.conn, req.project, req.ref, req.path))
  handle('forge.tree', (req) => forgeOf().tree(req.conn, req.project, req.ref, req.path, req.refresh))
  handle('forge.branches', (req) => forgeOf().branches(req.conn, req.project, req.search, req.refresh))
  handle('forge.commits', (req) => forgeOf().commits(req.conn, req.project, req.ref, req.page))
  handle('forge.commit', (req) => forgeOf().commit(req.conn, req.project, req.sha))
  handle('forge.compare', (req) => forgeOf().compare(req.conn, req.project, req.base, req.head))
  handle('forge.pushes', (req) => forgeOf().pushes(req.conn, req.project, req.refresh))
  handle('forge.pipelines', (req) => forgeOf().pipelines(req.conn, req.project, { ref: req.ref, mr: req.mr, sha: req.sha, page: req.page }, req.refresh))
  handle('forge.jobs', (req) => forgeOf().jobs(req.conn, req.project, req.pipelineId))
  handle('forge.jobLog', (req) => forgeOf().jobLog(req.conn, req.project, req.jobId))
  handle('trust.folder', (req) => trustChatFolder(req.path, mainWindow))
  handle('prompts.project', (req) => readProjectPrompts(req.root, (path) => trust.isTrusted(path)))
  handle('accounts.list', () => accounts.list())
  handle('accounts.add', (req) => accounts.add(req))
  handle('accounts.update', (req) => accounts.update(req.id, req.patch))
  handle('accounts.remove', async (req) => {
    // вход, который идёт в папке аккаунта, прервать до удаления папки
    await engine?.rpc().call('login.cancel', { id: req.id }).catch(() => undefined)
    const { home } = accounts.remove(req.id)
    if (home) {
      try {
        rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
      } catch (e) {
        log.warn(`папка аккаунта не удалена: ${(e as Error).message}`)
      }
    }
  })
  handle('accounts.setKey', (req) => accounts.setKey(req.id, req.key))
  handle('net.check', (req) => checkHosts(req.hosts))
  handle('vpn.state', () => vpn!.current())
  handle('vpn.check', () => vpn!.check())
  handle('dialog.pickFolder', async (req) => {
    // e2e: нативный диалог не нажать — папка из EFPAT_E2E_PICK_DIR, только с отдельной папкой данных
    if (process.env.EFPAT_DATA_DIR && process.env.EFPAT_E2E_PICK_DIR) return process.env.EFPAT_E2E_PICK_DIR
    const res = await dialog.showOpenDialog(mainWindow!, { title: req.title ?? t('Выберите папку'), defaultPath: req.defaultPath, properties: ['openDirectory'] })
    return res.canceled ? null : (res.filePaths[0] ?? null)
  })
  handle('dialog.saveText', async (req) => {
    const name = req.defaultName.replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').trim().slice(0, 120) || 'export'
    const res = await dialog.showSaveDialog(mainWindow!, {
      title: req.title ?? t('Сохранить'),
      defaultPath: join(app.getPath('documents'), `${name}.${req.ext}`),
      filters: [{ name: req.ext.toUpperCase(), extensions: [req.ext] }],
    })
    if (res.canceled || !res.filePath) return null
    await writeFile(res.filePath, req.text, 'utf8')
    return res.filePath
  })
  handle('dialog.openText', async (req) => {
    const res = await dialog.showOpenDialog(mainWindow!, {
      title: req.title ?? t('Открыть'),
      defaultPath: app.getPath('documents'),
      filters: [{ name: req.ext.map((e) => e.toUpperCase()).join(', '), extensions: req.ext }],
      properties: ['openFile'],
    })
    const file = res.canceled ? undefined : res.filePaths[0]
    if (!file) return null
    denyNetwork(resolve(file))
    if ((await stat(file)).size > req.maxBytes)
      throw Object.assign(new Error(t('Файл больше {n} МБ', { n: Math.round(req.maxBytes / 1024 / 1024) })), { code: 'FILE_TOO_BIG' })
    const text = await readFile(file, 'utf8')
    return { name: basename(file), text: text.charCodeAt(0) === 0xfeff ? text.slice(1) : text }
  })
  handle('shell.openExternal', (req) => openExternalSafe(req.url, mainWindow))
  handle('shell.showItemInFolder', (req) => {
    denyNetwork(resolve(req.path))
    shell.showItemInFolder(resolve(req.path))
  })
  handle('shell.openTerminal', (req) => {
    denyNetwork(resolve(req.cwd))
    openTerminal(resolve(req.cwd))
  })
}

/** Сжатие в простое для движка (sessions/idleCompact.ts): включено, порог контекста, инструкция /compact. */
function compactWire(s: AppSettings): { enabled: boolean; minTokens: number; prompt: string } {
  const a = s.chat.autoCompact
  return { enabled: a.idle, minTokens: a.minTokens, prompt: a.prompt }
}

function onSettingsChanged(s: AppSettings, prev: AppSettings): void {
  nativeTheme.themeSource = s.theme
  pushTo(mainWindow, 'settings.changed', s)
  if (JSON.stringify(s.files.exclude) !== JSON.stringify(prev.files.exclude)) files.setFolders(workspaces.getCurrent()?.folders ?? [])
  if (JSON.stringify(s.proxy) !== JSON.stringify(prev.proxy))
    void applyProxy(s.proxy).then((eff) => {
      git.setProxy(eff)
      return engine?.rpc().call('proxy.set', { url: eff.url, noProxy: eff.noProxy })
    })
  if (JSON.stringify(s.vpn) !== JSON.stringify(prev.vpn)) vpn?.apply()
  if (JSON.stringify(s.chat.autoCompact) !== JSON.stringify(prev.chat.autoCompact)) void engine?.rpc().call('compact.set', compactWire(s)).catch(() => undefined)
  if (s.ui.appIcon !== prev.ui.appIcon) {
    applyAppIcon()
    void syncShortcutIcons(s.ui.appIcon)
  }
}

/** Значок окна на панели задач — выбранный в «Оформлении»; маскот в сборке и так у exe. */
function applyAppIcon(): void {
  const img = appIconImage(settings.get().ui.appIcon)
  if (mainWindow && !mainWindow.isDestroyed() && !img.isEmpty()) mainWindow.setIcon(img)
}

app.whenReady().then(async () => {
  // macOS из Dock: PATH и прокси — из окружения входа пользователя (до прокси и утилит)
  await importLoginShellEnv()
  if (!devUrl) handleAppProtocol(join(import.meta.dirname, '../renderer'))
  handlePreviewProtocol(previews, devOrigin)
  hardenSession(devOrigin)
  nativeTheme.themeSource = settings.get().theme
  let prev = settings.get()
  settings.on('changed', (s) => {
    onSettingsChanged(s, prev)
    prev = s
  })
  nativeTheme.on('updated', () => setOverlay(mainWindow, overlayColors()))

  const proxy = await applyProxy(settings.get().proxy)
  git.setProxy(proxy)
  // проверка внутренней сети — до утилит: они получат состояние при старте (onReady)
  vpn = new VpnMonitor({ settings: () => settings.get().vpn, onChange: onVpnChanged, log: (l, m) => (l === 'warn' ? log.warn(m) : log.info(m)) })
  vpn.apply()
  // ключи API — только под шифрованием Windows (DPAPI) текущего пользователя
  accounts = new AccountStore(paths.config, paths.homes, {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (plain) => safeStorage.encryptString(plain).toString('base64'),
    decrypt: (sealed) => safeStorage.decryptString(Buffer.from(sealed, 'base64')),
  })
  accounts.on('changed', (list) => {
    pushTo(mainWindow, 'accounts.changed', list)
  })
  const childEnv = {
    ...process.env,
    EFPAT_PROXY_URL: proxy.url ?? '',
    EFPAT_NO_PROXY: proxy.noProxy,
    EFPAT_CLAUDE_EXE: claudeExePath(),
    EFPAT_APP_VERSION: app.getVersion(),
    EFPAT_TRANSCRIPTS_DIR: paths.transcripts,
  }
  // движок спрашивает аккаунты и ключи у main; окно ключей не видит никогда
  const bad = (m: string) => Object.assign(new Error(m), { code: 'BAD_REQUEST' })
  const idOf = (p: unknown) => {
    const id = (p as { id?: unknown })?.id
    if (typeof id !== 'string' || !id) throw bad(t('нет id аккаунта'))
    return id
  }
  engine = startUtility('engine', enginePath, childEnv, {
    'account.get': (p: unknown) => accounts.get(idOf(p)) ?? null,
    'account.secret': (p: unknown) => accounts.secret(idOf(p)),
    'account.home': (p: unknown) => accounts.homeOf(idOf(p)),
    'account.record': (p: unknown) => {
      const r = p as { id: string; ok?: unknown; message?: unknown; identity?: unknown; models?: unknown; signedIn?: unknown }
      const identity = r.identity && typeof r.identity === 'object' ? (r.identity as { email?: string; organization?: string; plan?: string }) : undefined
      accounts.recordCheck(idOf(p), {
        ok: r.ok === true,
        message: typeof r.message === 'string' ? r.message : '',
        identity: identity ? { email: identity.email, organization: identity.organization, plan: identity.plan } : undefined,
        models: Array.isArray(r.models) ? r.models.filter((m): m is string => typeof m === 'string').slice(0, 200) : undefined,
        signedIn: typeof r.signedIn === 'boolean' ? r.signedIn : undefined,
      })
    },
    // доверенная ли рабочая папка агента: грузить ли из неё настройки проекта Claude Code (хуки/MCP/env) — F3
    'trust.check': (p: unknown) => {
      const path = (p as { path?: unknown })?.path
      return typeof path === 'string' && path ? trust.isTrusted(path) : false
    },
  })
  // движок перезапустился после сбоя — окну нужен новый канал, движку — состояние VPN
  let engineStarts = 0
  engine.onReady(() => {
    void engine?.rpc().call('vpn.set', vpnWire()).catch(() => undefined)
    void engine?.rpc().call('compact.set', compactWire(settings.get())).catch(() => undefined)
    if (engineStarts++ > 0 && mainWindow) connectUtilityPort(mainWindow, engine, 'engine')
  })
  // внешние Git-серверы: токены под DPAPI, запросы — net.fetch (прокси сессии, сертификаты Windows)
  const forgeStore = new ForgeStore(paths.config, {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (plain) => safeStorage.encryptString(plain).toString('base64'),
    decrypt: (sealed) => safeStorage.decryptString(Buffer.from(sealed, 'base64')),
  })
  // e2e: подделка сервера на http://127.0.0.1 — только с отдельной папкой данных и явным флагом
  forge = new ForgeService(forgeStore, (url, init) => net.fetch(url, init), confirmMerge, !!process.env.EFPAT_DATA_DIR && process.env.EFPAT_E2E_FORGE === '1', confirmComment)
  git.setClassifier((host) => forge?.classify(host))
  forgeStore.on('changed', (list) => pushTo(mainWindow, 'forge.changed', list))
  history = startUtility('history', historyPath, {
    ...childEnv,
    EFPAT_INDEX_DIR: paths.index,
    EFPAT_ACCOUNT_HOMES: paths.homes,
    // поток статистики утилиты истории — свой собранный файл
    EFPAT_STATS_WORKER: statsWorkerPath,
    EFPAT_USER_DB: join(paths.config, 'user.db'),
  })
  let historyStarts = 0
  history.onReady(() => {
    if (historyStarts++ > 0 && mainWindow) connectUtilityPort(mainWindow, history, 'history')
  })

  watcherUtil = startUtility('watcher', watcherPath, childEnv)
  // терминалы — своя утилита: сбой псевдотерминала не задевает агентов и историю
  // claude.exe — для Remote Control во вкладке терминала (вход по подписке Claude)
  terminal = startUtility('terminal', terminalPath, { ...childEnv, EFPAT_NODE_PTY: nodePtyPath(), EFPAT_CLAUDE_EXE: claudeExePath() })
  let terminalStarts = 0
  terminal.onReady(() => {
    if (terminalStarts++ > 0 && mainWindow) connectUtilityPort(mainWindow, terminal, 'terminal')
  })
  watcher.attach(watcherUtil)

  const argFolder = folderFromArgv(process.argv)
  if (argFolder) workspaces.open([argFolder])
  else workspaces.restore(settings.get().lastWorkspaceId)
  files.setFolders(workspaces.getCurrent()?.folders ?? [])
  void git.setFolders(workspaces.getCurrent()?.folders ?? [])
  files.on('changed', (changed) => {
    pushTo(mainWindow, 'fs.changed', { paths: changed })
    git.onFilesChanged(changed)
  })
  git.on('changed', (roots) => pushTo(mainWindow, 'git.changed', { roots }))
  git.on('progress', (p) => pushTo(mainWindow, 'git.progress', p))
  workspaces.on('changed', (w) => {
    files.setFolders(w?.folders ?? [])
    void git.setFolders(w?.folders ?? [])
    pushTo(mainWindow, 'workspace.changed', w)
    if (w?.folders.length) settings.update({ lastWorkspaceId: w.id })
  })

  registerIpc()
  // macOS: короткое меню приложения (своё меню — в заголовке окна); пункт меню показывает окно и зовёт команду
  installMacMenu((command) => {
    showWindow()
    pushTo(mainWindow, 'menu.command', { command })
  })
  // macOS: значок в Dock при разработке (в сборке — из .app)
  if (IS_MAC && !app.isPackaged) app.dock?.setIcon(join(import.meta.dirname, '../../build/icon.png'))
  mainWindow = createWindow()
  applyAppIcon()
  // ярлыки — под выбранный значок (выбрали в другой версии, переустановка вернула маскота)
  setTimeout(() => void syncShortcutIcons(settings.get().ui.appIcon), 3000)
  log.info(`запуск ${app.getVersion()}, Electron ${process.versions.electron}`)
})

app.on('second-instance', (_e, argv) => {
  const folder = folderFromArgv(argv)
  if (folder) workspaces.open([folder])
  showWindow()
})

app.on('before-quit', (e) => {
  vpn?.stop()
  if (quitting || !engine) return
  // закрыть процессы агентов (claude.exe и др.) до выхода, но не дольше 3 секунд
  quitting = true
  e.preventDefault()
  // идущие fetch/pull/push — отменить (их дерево процессов иначе переживёт приложение)
  git.dispose()
  const done = () => {
    engine?.stop()
    history?.stop()
    watcherUtil?.stop()
    terminal?.stop()
    app.quit()
  }
  const timer = setTimeout(done, 3000)
  void Promise.allSettled([engine.rpc().call('shutdown'), history?.rpc().call('shutdown'), terminal?.rpc().call('shutdown')])
    .finally(() => {
    clearTimeout(timer)
    done()
  })
})

// macOS: приложение живёт без окон (значок в Dock), выход — ⌘Q; щелчок по значку возвращает окно
app.on('window-all-closed', () => {
  if (!IS_MAC) app.quit()
})
app.on('activate', () => showWindow())

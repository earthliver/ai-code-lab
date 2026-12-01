import { extname } from 'node:path'
import { isBlockedPath, isInsideDir } from '@efpat/shared/dangerousPath'
import { isOfficeDocument, isSecretPath, isViewerFile } from '@efpat/shared/openable'

/**
 * Расширения, которые Windows по двойному щелчку запускает или исполняет, а не показывает:
 * к PATHEXT — ярлыки, установщики, справка, образы дисков, файлы реестра и поиска.
 */
const RUNNABLE = [
  '.exe', '.com', '.bat', '.cmd', '.scr', '.pif', '.cpl', '.msc', '.msi', '.msp', '.msix', '.msixbundle', '.appx', '.appxbundle',
  '.appinstaller', '.application', '.appref-ms', '.lnk', '.url', '.hta', '.chm', '.jar', '.reg', '.inf', '.scf', '.diagcab',
  '.ps1', '.psm1', '.psd1', '.vbs', '.vbe', '.js', '.jse', '.wsf', '.wsh', '.ws', '.wsc', '.xll', '.gadget', '.xbap',
  '.settingcontent-ms', '.library-ms', '.search-ms', '.searchconnector-ms', '.iso', '.img', '.vhd', '.vhdx',
]

/**
 * macOS: что Finder по двойному щелчку запускает, ставит или исполняет, а не показывает: программы (.app — папка-пакет),
 * сценарии Терминала и AppleScript, Automator, установщики и образы, профили, расширения системы, ярлыки-ссылки.
 * Файл без расширения с правом на запуск Finder тоже запускает (в Терминале) — его проверяет вызывающий (`executable`).
 */
const RUNNABLE_MAC = [
  '.app', '.command', '.tool', '.sh', '.zsh', '.bash', '.csh', '.ksh', '.terminal', '.scpt', '.scptd', '.applescript', '.workflow',
  '.action', '.pkg', '.mpkg', '.dmg', '.iso', '.img', '.mobileconfig', '.prefpane', '.saver', '.kext', '.osax', '.qlgenerator',
  '.jar', '.webloc', '.inetloc', '.fileloc', '.url',
]

/** запускается ли файл при «Открыть во внешней программе» (а не открывается в просмотрщике) */
export function isRunnable(path: string, pathext = process.env.PATHEXT ?? '', platform: NodeJS.Platform = process.platform): boolean {
  const ext = extname(path).toLowerCase()
  if (!ext) return false
  if (platform === 'darwin') return RUNNABLE_MAC.includes(ext)
  if (RUNNABLE.includes(ext)) return true
  return pathext
    .toLowerCase()
    .split(';')
    .some((e) => e.trim() === ext)
}

/** символы смены направления письма: ими `.exe` выдают за чужое расширение (`photo\u202egpj.exe`) */
const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g

/** имя с видимыми символами направления: `photo[U+202E]gpj.exe` */
export function showBidi(s: string): string {
  return s.replace(BIDI, (c) => `[U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}]`)
}

export type OpenDecision = 'open' | 'deny-network' | 'ask'

/**
 * Документ Office по ссылке (настройка `chat.officeLinks`): `ask` — всегда с вопросом (по умолчанию), `untrusted` —
 * с вопросом только в папке без доверия, `open` — без вопроса, как двойной щелчок в Проводнике.
 */
export interface OfficeLinks {
  mode: 'ask' | 'untrusted' | 'open'
  /** папка файла доверена (TrustStore) */
  trusted: boolean
}

/** Подробности для `openDecision`: кто просит открыть, правило для Office, ОС и право на запуск (macOS). */
export interface OpenOptions {
  untrusted?: boolean
  office?: OfficeLinks
  platform?: NodeJS.Platform
  /** macOS: у файла есть право на запуск — Finder его исполнит, какое бы ни было расширение */
  executable?: boolean
}

/**
 * Что делать с «Открыть во внешней программе»:
 * сетевые пути вне рабочей области — отказ (Windows отдаёт хосту хеш учётки);
 * исполняемое, имя с символами направления или файл вне рабочей области — только после вопроса.
 *
 * `untrusted` — открыть просит ссылка из ответа модели или чужого документа, а не человек из проводника. Такой текст
 * может нарисовать ссылку на что угодно, поэтому без вопроса открывается только то, что внешняя программа лишь
 * показывает (белый список `isViewerFile`): документ с макросами, сценарий `.py`, подключение `.rdp` и любой
 * незнакомый тип — после вопроса, как и файл с секретом в имени или из папки с ключами. Канал `fs.openExternal`
 * считает вызов таким, пока окно прямо не сказало, что открыть просит человек (`trusted`).
 */
export function openDecision(path: string, folders: string[], pathext?: string, opts: OpenOptions = {}): OpenDecision {
  const { untrusted = false, office = { mode: 'ask', trusted: false }, platform = process.platform, executable = false } = opts
  if (isBlockedPath(path, folders, platform)) return 'deny-network'
  const inWorkspace = folders.some((f) => isInsideDir(path, f, platform))
  if (isRunnable(path, pathext, platform) || executable || showBidi(path) !== path || !inWorkspace) return 'ask'
  if (untrusted && (!isViewerFile(path) || isSecretPath(path))) return 'ask'
  if (untrusted && isOfficeDocument(path) && (office.mode === 'ask' || (office.mode === 'untrusted' && !office.trusted))) return 'ask'
  return 'open'
}

/**
 * Значок приложения на панели задач и в трее — на выбор в «Настройках» → «Оформление» (при
 * проверках окно было с серым значком, установленное — с зелёным). mascot — маскот (как у exe), mono — он же в
 * сером, atom — значок Electron, с которым идут проверочные запуски (default_app Electron, MIT).
 * Картинки: при разработке — build/, в сборке — resources/app-icons (extraResources в electron-builder.yml).
 *
 * Кнопку на панели задач Windows рисует значком ЯРЛЫКА с тем же AppUserModelID, если он ей известен: `setIcon` окна его
 * не перебивает (опыт 27.11: окно с ярлыком в «Пуске» — значок ярлыка и после `setIcon`, и после `setAppDetails`). Поэтому
 * собранное приложение меняет значок своих ярлыков (`syncShortcutIcons`: «Пуск», рабочий стол, закреплённые на панели
 * задач — по пути к exe); новый значок кнопка берёт со следующего запуска. Трей и окно — сразу.
 */
import { app, nativeImage, shell, type NativeImage } from 'electron'
import { execFile } from 'node:child_process'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { log } from './log'
import type { AppSettings } from '@efpat/shared'

export type AppIconChoice = AppSettings['ui']['appIcon']

const file = (name: string) => (app.isPackaged ? join(process.resourcesPath, 'app-icons', name) : join(import.meta.dirname, '../../build', name === 'mascot.png' ? 'icon.png' : `app-icons/${name}`))

/** Серый вариант: яркость пикселя вместо цвета, прозрачность прежняя (BGRA). */
function grayscale(img: NativeImage): NativeImage {
  const size = img.getSize()
  const px = img.toBitmap()
  for (let i = 0; i < px.length; i += 4) {
    const y = Math.round(0.114 * px[i]! + 0.587 * px[i + 1]! + 0.299 * px[i + 2]!)
    px[i] = px[i + 1] = px[i + 2] = y
  }
  return nativeImage.createFromBitmap(px, size)
}

const cache = new Map<AppIconChoice, NativeImage>()

/** Картинка значка; файла нет — пустая (окно останется со значком exe). */
export function appIconImage(choice: AppIconChoice): NativeImage {
  let img = cache.get(choice)
  if (!img) {
    const base = nativeImage.createFromPath(file(choice === 'atom' ? 'atom.png' : 'mascot.png')).resize({ width: 256, height: 256, quality: 'best' })
    img = base.isEmpty() ? base : choice === 'mono' ? grayscale(base) : base
    cache.set(choice, img)
  }
  return img
}

/** ICO из одной картинки 256×256 (запись PNG внутри ICO — Windows Vista и новее): значок ярлыка — только файлом .ico. */
export function icoFromPng(png: Buffer): Buffer {
  const head = Buffer.alloc(22)
  head.writeUInt16LE(0, 0)
  head.writeUInt16LE(1, 2)
  head.writeUInt16LE(1, 4)
  // ширина и высота 256 пишутся нулём
  head.writeUInt8(0, 6)
  head.writeUInt8(0, 7)
  head.writeUInt16LE(1, 10)
  head.writeUInt16LE(32, 12)
  head.writeUInt32LE(png.length, 14)
  head.writeUInt32LE(22, 18)
  return Buffer.concat([head, png])
}

/** Ярлыки, по которым Windows рисует кнопку приложения: «Пуск» (и папки в нём на уровень), рабочий стол, закреплённые. */
async function shortcutDirs(): Promise<string[]> {
  const appData = app.getPath('appData')
  const start = join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs')
  const sub = await readdir(start, { withFileTypes: true })
    .then((list) => list.filter((d) => d.isDirectory()).map((d) => join(start, d.name)))
    .catch(() => [] as string[])
  return [start, ...sub, app.getPath('desktop'), join(appData, 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar')]
}

const samePath = (a: string, b: string) => resolve(a).toLowerCase() === resolve(b).toLowerCase()

/**
 * Значок ярлыков собранного приложения — под выбор в «Оформлении». Только ярлыки, которые ведут на этот exe; маскот —
 * значок самого exe, остальные — .ico в папке данных. Проверочные запуски (EFPAT_DATA_DIR) ярлыков не трогают.
 * Файловые операции асинхронные (рабочий стол бывает в OneDrive — синхронный вызов в main мог бы встать), любой сбой —
 * строка в журнале, а не окно ошибки.
 */
export async function syncShortcutIcons(choice: AppIconChoice): Promise<number> {
  if (process.platform !== 'win32' || !app.isPackaged || process.env.EFPAT_DATA_DIR) return 0
  try {
    let icon = process.execPath
    if (choice !== 'mascot') {
      const img = appIconImage(choice)
      if (img.isEmpty()) return 0
      const dir = join(app.getPath('userData'), 'app-icons')
      await mkdir(dir, { recursive: true })
      icon = join(dir, `${choice}.ico`)
      await writeFile(icon, icoFromPng(img.toPNG()))
    }
    let changed = 0
    for (const dir of await shortcutDirs()) {
      const names = await readdir(dir).catch(() => [] as string[])
      for (const name of names.filter((n) => n.toLowerCase().endsWith('.lnk'))) {
        const path = join(dir, name)
        try {
          const lnk = shell.readShortcutLink(path)
          if (!lnk.target || !samePath(lnk.target, process.execPath)) continue
          if (lnk.icon && samePath(lnk.icon, icon) && (lnk.iconIndex ?? 0) === 0) continue
          // остальные поля ярлыка (AppUserModelID, аргументы, папка) — прежние
          if (shell.writeShortcutLink(path, 'update', { ...lnk, icon, iconIndex: 0 })) changed++
        } catch {
          // ярлык занят или битый — пропускаем
        }
      }
    }
    if (changed) {
      log.info(`значок приложения «${choice}»: ярлыков обновлено ${changed}`)
      refreshShellIcons()
    }
    return changed
  } catch (e) {
    log.warn(`значок приложения: ярлыки не обновлены (${(e as Error).message})`)
    return 0
  }
}

/**
 * Панель задач держит значок ярлыка в кэше до перезапуска Проводника: без сигнала «значки изменились»
 * (SHChangeNotify SHCNE_ASSOCCHANGED) новое окно открывалось со старым значком (опыт 27.11; `ie4uinit -show` не помог).
 * API в Electron нет — PowerShell по полному пути, сценарий без ввода пользователя через -EncodedCommand. Запускается
 * только когда ярлыки действительно поменялись.
 */
function refreshShellIcons(): void {
  const script = [
    `Add-Type -Namespace Efpat -Name Shell -MemberDefinition '[DllImport("shell32.dll")] public static extern void SHChangeNotify(int e, uint f, IntPtr a, IntPtr b);'`,
    '[Efpat.Shell]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)',
  ].join('; ')
  const ps = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  execFile(ps, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, timeout: 15_000 }, (e) => {
    if (e) log.warn(`значок приложения: оболочка не обновила значки (${e.message})`)
  })
}

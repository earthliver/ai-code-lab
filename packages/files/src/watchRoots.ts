import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { createExcluder } from './excludes'

/**
 * Подпапки, за которыми не следим никогда: облачные (на случай, если корень облака — обычная папка),
 * служебные Windows и тяжёлые (кеши браузеров, SDK, сборки) — события оттуда идут потоком и проводнику не нужны.
 */
const WATCH_SKIP = /^(node_modules|\.git|appdata|android|library|nextcloud\d*|onedrive( - .*)?|\$recycle\.bin|system volume information|\.gradle|\.venv|venv|__pycache__)$/i
/** macOS: корзина, медиатеки Фото и Музыки (пакеты на десятки тысяч файлов), служебные тома */
const WATCH_SKIP_MAC = /^(\.trash|\.spotlight-v100|\.fseventsd|\.documentrevisions-v100|.*\.photoslibrary|.*\.musiclibrary)$/i
const skipWatch = (name: string) => WATCH_SKIP.test(name) || (process.platform === 'darwin' && WATCH_SKIP_MAC.test(name))

export interface WatchRoot {
  path: string
  recursive: boolean
}

/**
 * Корни наблюдения рабочей области. Рекурсивно за папкой целиком не следим: в профиль пользователя входят
 * облачные папки (Nextcloud, OneDrive). На событие оттуда libuv вызывает GetLongPathNameW, тот обходит заглушки
 * облака и ждёт облачного клиента — поток наблюдения зависает. Поэтому сама папка — без рекурсии (видно появление
 * подпапок и файлов верхнего уровня), её подпапки — рекурсивно, кроме ссылок и точек повторной обработки (так Node
 * видит корни Nextcloud и OneDrive, junction-папки «Application Data» и т.п.), служебных и исключённых настройками.
 */
export async function watchRoots(folders: string[], excludes: string[], limit = 300): Promise<WatchRoot[]> {
  const exclude = createExcluder(excludes)
  const out: WatchRoot[] = []
  for (const folder of folders) {
    out.push({ path: folder, recursive: false })
    let entries
    try {
      entries = await readdir(folder, { withFileTypes: true })
    } catch {
      continue
    }
    for (const d of entries) {
      if (out.length >= limit) return out
      if (!d.isDirectory() || skipWatch(d.name) || exclude(d.name)) continue
      out.push({ path: join(folder, d.name), recursive: true })
    }
  }
  return out
}

/** Можно ли следить за подпапкой рабочей области (для папок, созданных после расчёта корней). */
export function isWatchableChild(name: string, excludes: string[]): boolean {
  return !skipWatch(name) && !createExcluder(excludes)(name)
}

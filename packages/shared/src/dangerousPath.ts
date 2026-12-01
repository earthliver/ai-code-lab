/**
 * «Опасный путь»: сетевой (UNC) или путь устройства. Обращение Windows к `\\хост\share` (SMB, WebDAV) отдаёт хосту
 * NTLM-хеш учётки, а такой путь может подложить prompt injection в вызов инструмента — запись в журнале остаётся,
 * даже если вызов запрещён. Поэтому пути из журналов, вызовов инструментов и окна до диска так не доходят.
 *
 * macOS: UNC и пути NT остаются опасными (их может подложить журнал из Windows), и к ним добавляются сетевые места
 * macOS: `/net/…` (autofs), `/Network/…` и тома `/Volumes/<имя>`, которые не помечены в таблице монтирования как
 * локальные (SMB, AFP, NFS, WebDAV). Вложенность — в семантике POSIX: «\» — обычный символ имени, а не разделитель
 * (иначе `/a/x\..\b` выглядел бы лежащим в `/a/b`).
 *
 * Только для Node (main, утилиты, agent-kit, engine): модуль тянет `node:path` и `node:fs`, окну его не импортировать.
 * Семантика — по ОС процесса; тесты задают ОС явно (`platform`), чтобы не зависеть от машины.
 */
import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { posix, win32 } from 'node:path'

/** два разделителя в начале (в любом сочетании `\` и `/`): `\\хост\share`, `//хост/share`, `\\?\…`, `\\.\…`, `\\?\UNC\…` */
const LEADING_PAIR = /^[\\/]{2}/
/** пространство имён NT: `\??\C:\…`, `\??\UNC\хост\…` — Win32 передаёт такой путь ядру как есть */
const NT_PREFIX = /^[\\/]\?\?[\\/]/
/** macOS: autofs и «Сеть» */
const MAC_NETWORK = /^\/(net|network)(\/|$)/i
const MAC_VOLUME = /^\/volumes\/[^/]+/i

let mounts: { at: number; local: Set<string> } | null = null

/** Точки монтирования, помеченные «local» (`mount` macOS), — в нижнем регистре; кэш 30 с. */
function localMounts(): Set<string> {
  if (mounts && Date.now() - mounts.at < 30_000) return mounts.local
  const local = new Set<string>()
  try {
    const out = execFileSync('/sbin/mount', [], { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] })
    for (const line of out.split('\n')) {
      const m = /^.+? on (.+) \(([^)]*)\)$/.exec(line)
      if (m && m[2]!.split(',').some((o) => o.trim() === 'local')) local.add(m[1]!.toLowerCase())
    }
  } catch {
    // таблицы нет — все тома /Volumes считаем внешними (осторожная сторона)
  }
  mounts = { at: Date.now(), local }
  return local
}

/** Том `/Volumes/<имя>` — сетевой или неизвестный? Ссылка на загрузочный том (`Macintosh HD` → `/`) — нет. */
function macForeignVolume(resolved: string): boolean {
  const vol = MAC_VOLUME.exec(resolved)?.[0]
  if (!vol) return false
  try {
    if (realpathSync(vol) === '/') return false
  } catch {
    // тома нет — дальше по таблице
  }
  return !localMounts().has(vol.toLowerCase())
}

/**
 * Сетевой путь или путь устройства — в том числе такой, который становится UNC после `resolve`
 * (относительный путь при сетевой текущей папке процесса).
 */
export function isDangerousPath(p: string, platform: NodeJS.Platform = process.platform): boolean {
  if (typeof p !== 'string' || !p) return false
  if (LEADING_PAIR.test(p) || NT_PREFIX.test(p)) return true
  try {
    if (platform === 'win32') return LEADING_PAIR.test(win32.resolve(p))
    const r = posix.resolve(p)
    if (LEADING_PAIR.test(r)) return true
    return platform === 'darwin' && (MAC_NETWORK.test(r) || macForeignVolume(r))
  } catch {
    // resolve не справился (NUL в пути и т. п.) — до диска такой путь не пускаем
    return true
  }
}

/**
 * Лежит ли путь внутри папки (или совпадает с ней) после `resolve`. Windows — регистр не важен, косые любые;
 * macOS — «/», регистр не важен (APFS по умолчанию); Linux — регистр важен.
 */
export function isInsideDir(path: string, dir: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform !== 'win32') {
    const fold = (s: string) => (platform === 'darwin' ? s.toLowerCase() : s)
    const p = fold(posix.resolve(path))
    const d = fold(posix.resolve(dir))
    return p === d || p.startsWith(d.endsWith('/') ? d : d + '/')
  }
  const p = win32.resolve(path).toLowerCase()
  const d = win32.resolve(dir).toLowerCase()
  // корень UNC после resolve оканчивается слэшем (`\\хост\share\`), обычная папка — нет
  const base = d.endsWith('\\') ? d : d + '\\'
  return p === d || p + '\\' === base || p.startsWith(base)
}

/**
 * Путь нельзя трогать: он опасный и не лежит внутри ни одной опасной же доверенной папки (сетевая папка, которую
 * пользователь сам открыл рабочей областью). Обычные доверенные папки опасный путь не разрешают: `..` из
 * `C:\work` до `\\хост` не доводит, а `\\хост\…` внутри `C:\work` не бывает.
 */
export function isBlockedPath(p: string, trustedRoots: readonly string[] = [], platform: NodeJS.Platform = process.platform): boolean {
  if (!isDangerousPath(p, platform)) return false
  return !trustedRoots.some((root) => isDangerousPath(root, platform) && isInsideDir(p, root, platform))
}

import { realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { t } from './i18n'
import { isDangerousPath } from './dangerousPath'

/**
 * Места, которые нельзя отдавать целиком: системные и программные папки, AppData, корень диска, весь профиль, сетевые
 * пути. Общая проверка: папки агентов (`@efpat/lab` delivery, задачи на компьютере) и доверие к папке чата (main).
 *
 * macOS: системные (/System, /Library, /Applications, /usr, /etc, /opt…), временные (/tmp и TMPDIR — аналог AppData\Temp),
 * ~/Library (кроме рабочего OneDrive в ~/Library/CloudStorage/OneDrive-*), корзина, корень тома, весь дом, сетевые и
 * внешние тома (dangerousPath). Регистр не важен (осторожная сторона: APFS по умолчанию без учёта регистра). Временную
 * папку и дом берём из env — проверки (e2e, тесты) подменяют их так же, как APPDATA в Windows.
 */
const norm = (p: string) => p.toLowerCase()
const inside = (child: string, root: string) => norm(child) === norm(root) || norm(child).startsWith(norm(root.endsWith(path.sep) ? root : root + path.sep))
const insidePosix = (child: string, root: string) => norm(child) === norm(root) || norm(child).startsWith(norm(root.endsWith('/') ? root : root + '/'))

/** системные папки macOS — без подмены */
const MAC_SYSTEM = ['/System', '/Library', '/Applications', '/usr', '/bin', '/sbin', '/etc', '/private/etc', '/opt', '/cores', '/dev', '/tmp', '/private/tmp']

/** настоящий путь папки из env (TMPDIR в macOS — ссылка /var → /private/var), нет папки — как есть */
function realOf(p: string): string {
  try {
    return realpathSync(p)
  } catch {
    return path.resolve(p)
  }
}

/** Где папки быть не может: системные и программные, AppData, корень диска, весь профиль, сетевые пути. */
export function forbiddenFolder(real: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  if (platform !== 'win32') return forbiddenPosix(real, env, platform)
  if (!path.isAbsolute(real)) return t('нужен полный путь к папке')
  if (/^\\\\/.test(real) || isDangerousPath(real)) return t('сетевая папка не подходит — выберите папку на этом компьютере')
  if (path.parse(real).root === real || norm(path.dirname(real)) === norm(real)) return t('целый диск не подходит — выберите папку на нём')
  const home = env.USERPROFILE || os.homedir()
  if (norm(real) === norm(home)) return t('весь профиль не подходит — выберите папку внутри него')
  const closed = [
    env.SystemRoot,
    env.windir,
    env.ProgramFiles,
    env['ProgramFiles(x86)'],
    env.ProgramW6432,
    env.ProgramData,
    env.APPDATA,
    env.LOCALAPPDATA,
    env.USERPROFILE ? path.join(env.USERPROFILE, 'AppData') : null,
  ].filter((p): p is string => !!p)
  const hit = closed.find((c) => inside(real, path.resolve(c)) || inside(path.resolve(c), real))
  return hit ? t('{path} — это системная или программная папка или она внутри неё', { path: real }) : null
}

function forbiddenPosix(real: string, env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string | null {
  const p = path.posix
  if (!p.isAbsolute(real)) return t('нужен полный путь к папке')
  const r = p.resolve(real)
  // до resolve: POSIX свернул бы «//хост/share» в «/хост/share»
  if (isDangerousPath(real, platform) || isDangerousPath(r, platform)) return t('сетевая папка или внешний диск не подходят — выберите папку на этом компьютере')
  if (r === '/' || (platform === 'darwin' && /^\/volumes\/[^/]+$/i.test(r))) return t('целый диск не подходит — выберите папку на нём')
  const home = env.HOME || os.homedir()
  if (norm(r) === norm(p.resolve(home))) return t('весь профиль не подходит — выберите папку внутри него')
  const lib = p.join(home, 'Library')
  // рабочий OneDrive живёт в ~/Library/CloudStorage/OneDrive-<организация>: его подпапки разрешены (вложения «Агентов»)
  const oneDrive = norm(r).startsWith(norm(p.join(lib, 'CloudStorage', 'OneDrive-'))) && r.split('/').length >= p.join(lib, 'CloudStorage').split('/').length + 1
  const closed = [
    ...(platform === 'darwin' ? MAC_SYSTEM : ['/bin', '/sbin', '/usr', '/etc', '/opt', '/boot', '/dev', '/proc', '/sys', '/tmp']),
    env.TMPDIR ? realOf(env.TMPDIR) : null,
    env.TMPDIR ? p.resolve(env.TMPDIR) : null,
    oneDrive ? null : platform === 'darwin' ? lib : null,
    p.join(home, '.Trash'),
  ].filter((c): c is string => !!c)
  const hit = closed.find((c) => insidePosix(r, c) || insidePosix(c, r))
  return hit ? t('{path} — это системная или программная папка или она внутри неё', { path: real }) : null
}

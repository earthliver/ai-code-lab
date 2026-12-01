import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

let cached: string | null | undefined

/** %SystemRoot%\System32\<name> — системная утилита по абсолютному пути (не из рабочей папки). */
export function sysExe(name: string): string {
  if (process.platform !== 'win32') return name
  return join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', 'System32', name)
}

/**
 * Абсолютный путь к git.exe. Ищем в стандартных местах установки и через where.exe, запущенный из
 * System32; **никогда не полагаемся на поиск по рабочей папке** — иначе git.exe/git.com, подложенный
 * в корень открытого репозитория, подменил бы настоящий git (libuv на Windows ищет сначала в cwd).
 * Возвращает null, если git не найден — тогда вызов пойдёт по имени (а поиск в cwd закрыт флагом
 * NoDefaultCurrentDirectoryInExePath, который приложение выставляет в каждом процессе).
 */
export function resolveGitPath(): string | null {
  if (cached !== undefined) return cached
  if (process.platform !== 'win32') {
    cached = posixGitPath()
    return cached
  }
  const candidates = [
    process.env.ProgramFiles && join(process.env.ProgramFiles, 'Git', 'cmd', 'git.exe'),
    process.env['ProgramW6432'] && join(process.env['ProgramW6432'], 'Git', 'cmd', 'git.exe'),
    process.env['ProgramFiles(x86)'] && join(process.env['ProgramFiles(x86)'], 'Git', 'cmd', 'git.exe'),
    process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Programs', 'Git', 'cmd', 'git.exe'),
  ].filter((p): p is string => !!p)
  for (const c of candidates) {
    if (existsSync(c)) {
      cached = c
      return c
    }
  }
  try {
    const sys32 = join(process.env.SystemRoot || 'C:\\Windows', 'System32')
    const out = execFileSync(sysExe('where.exe'), ['git.exe'], { cwd: sys32, encoding: 'utf8', windowsHide: true, timeout: 5000 })
    for (const line of out.split(/\r?\n/)) {
      const p = line.trim()
      // только абсолютный путь вне System32 (where ищет и cwd — System32 безопасна, но git там не стоит)
      if (p && /\\git\.exe$/i.test(p) && existsSync(p)) {
        cached = p
        return p
      }
    }
  } catch {
    // git не найден
  }
  cached = null
  return null
}

/**
 * macOS/Linux: git по абсолютному пути. Приложение из Dock получает PATH `/usr/bin:/bin:…`, а `/usr/bin/git` в macOS —
 * обёртка xcrun: без принятой лицензии Xcode она падает, без Command Line Tools — предлагает их установить. Поэтому
 * сначала Homebrew, git инструментов разработчика (DEVELOPER_DIR, Command Line Tools), обёртка — последней.
 */
function posixGitPath(env: NodeJS.ProcessEnv = process.env): string {
  const candidates = [
    '/opt/homebrew/bin/git',
    '/usr/local/bin/git',
    env.DEVELOPER_DIR && join(env.DEVELOPER_DIR, 'usr', 'bin', 'git'),
    '/Library/Developer/CommandLineTools/usr/bin/git',
    '/usr/bin/git',
  ].filter((p): p is string => !!p)
  return candidates.find((c) => existsSync(c)) ?? 'git'
}

/** Для тестов: сбросить кеш найденного пути. */
export function resetGitPathCache(): void {
  cached = undefined
}

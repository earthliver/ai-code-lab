import { existsSync } from 'node:fs'
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path'
import { isDangerousPath } from '@efpat/shared/dangerousPath'

/**
 * Консоли, в которых можно выполнить блок кода из ответа (кнопка ▶) или команду «!»: что есть на этой машине. Только
 * полные пути (F1: голое имя ищется сначала в рабочей папке). Windows PowerShell 5.1 и cmd есть всегда; PowerShell 7 и
 * Git Bash — если установлены (команда ушла в 5.1, а скрипту нужна была семёрка — `&&`, `??`).
 */
export type ShellId = 'powershell' | 'pwsh' | 'cmd' | 'gitbash'
export const SHELL_IDS: readonly ShellId[] = ['powershell', 'pwsh', 'cmd', 'gitbash']

export interface ShellInfo {
  id: ShellId
  /** подпись в списке — названия программ, не переводятся */
  label: string
  path: string
}

const LABEL: Record<ShellId, string> = { powershell: 'Windows PowerShell 5.1', pwsh: 'PowerShell 7', cmd: 'cmd', gitbash: 'Git Bash' }

/** Первый существующий файл из списка; относительные пути не берём. */
function first(paths: (string | undefined)[], exists: (p: string) => boolean): string | undefined {
  return paths.find((p): p is string => !!p && isAbsolute(p) && exists(p))
}

/** Папки PATH: только абсолютные и не сетевые (проверка сетевого пути шла бы на чужой сервер с входом Windows, F8). */
function pathDirs(env: NodeJS.ProcessEnv): string[] {
  return (env.PATH ?? env.Path ?? '').split(delimiter).filter((d) => d && isAbsolute(d) && !isDangerousPath(d))
}

export function detectShells(env: NodeJS.ProcessEnv = process.env, exists: (p: string) => boolean = existsSync): ShellInfo[] {
  const sys = join(env.SystemRoot || 'C:\\Windows', 'System32')
  const pf = [env.ProgramFiles, env.ProgramW6432].filter((p): p is string => !!p)
  const dirs = pathDirs(env)
  const found: Partial<Record<ShellId, string>> = {
    powershell: first([join(sys, 'WindowsPowerShell', 'v1.0', 'powershell.exe')], exists),
    // сначала места установки, PATH — последним
    pwsh: first(
      [
        ...pf.map((p) => join(p, 'PowerShell', '7', 'pwsh.exe')),
        // установка на пользователя без прав администратора (ZIP-выпуск в %LOCALAPPDATA%\Programs)
        env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Programs', 'PowerShell', '7', 'pwsh.exe') : undefined,
        env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'pwsh.exe') : undefined,
        ...dirs.map((d) => join(d, 'pwsh.exe')),
      ],
      exists,
    ),
    cmd: first([join(sys, 'cmd.exe')], exists),
    gitbash: first(
      [
        ...pf.map((p) => join(p, 'Git', 'bin', 'bash.exe')),
        env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Programs', 'Git', 'bin', 'bash.exe') : undefined,
        // git из PATH в раскладке Git for Windows (<корень>\cmd\git.exe) — bash рядом, в <корень>\bin
        ...dirs.filter((d) => basename(d).toLowerCase() === 'cmd' && exists(join(d, 'git.exe'))).map((d) => join(dirname(d), 'bin', 'bash.exe')),
      ],
      exists,
    ),
  }
  return SHELL_IDS.flatMap((id) => (found[id] ? [{ id, label: LABEL[id], path: found[id]! }] : []))
}

let cached: ShellInfo[] | undefined
/** Список на запуск движка: установка новой консоли — после перезапуска приложения. */
export function shells(): ShellInfo[] {
  return (cached ??= detectShells())
}

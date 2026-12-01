/**
 * macOS: приложение, запущенное из Dock или Finder, получает от launchd голое окружение — без PATH пользователя,
 * прокси из профиля оболочки. Как VS Code, один раз при запуске спрашиваем окружение у
 * login-оболочки пользователя и берём из него только нужные переменные. Из терминала (есть TERM) и в проверках
 * (EFPAT_DATA_DIR) окружение уже то, что нужно, — ничего не делаем. Значения в журнал не пишутся, только имена.
 */
import { execFile, execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { parseScutilProxy } from '@efpat/shared'
import { log } from './log'

/** что берём из окружения входа: PATH — заменяем (у оболочки он полнее), остальное — если в приложении нет */
const WANTED = ['PATH', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'NODE_EXTRA_CA_CERTS', 'DEVELOPER_DIR', 'LANG', 'LC_ALL', 'LC_CTYPE']
const TIMEOUT_MS = 10_000

/** Разобрать вывод `env -0` между маркерами. */
export function parseShellEnv(out: string, mark: string): Record<string, string> {
  const a = out.indexOf(mark)
  const b = out.lastIndexOf(mark)
  if (a < 0 || b <= a) return {}
  const env: Record<string, string> = {}
  for (const line of out.slice(a + mark.length, b).split('\0')) {
    const i = line.indexOf('=')
    if (i > 0) env[line.slice(0, i)] = line.slice(i + 1)
  }
  return env
}

export async function importLoginShellEnv(): Promise<void> {
  if (process.platform !== 'darwin' || process.env.TERM || process.env.EFPAT_DATA_DIR) return
  const shell = process.env.SHELL && isAbsolute(process.env.SHELL) && existsSync(process.env.SHELL) ? process.env.SHELL : '/bin/zsh'
  const mark = `__EFPAT_ENV_${randomBytes(6).toString('hex')}__`
  const started = Date.now()
  const out = await new Promise<string>((resolve) => {
    execFile(
      shell,
      ['-ilc', `printf '%s' '${mark}'; /usr/bin/env -0; printf '%s' '${mark}'`],
      { timeout: TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8', env: { ...process.env, EFPAT_SHELL_ENV: '1' } },
      (err, stdout) => {
        if (err && !stdout) log.warn(`окружение входа не получено: ${err.message.split('\n')[0]}`)
        resolve(stdout ?? '')
      },
    )
  })
  const env = parseShellEnv(out, mark)
  const taken: string[] = []
  for (const k of WANTED) {
    const v = env[k]
    if (!v) continue
    if (k === 'PATH' || process.env[k] === undefined) {
      process.env[k] = v
      taken.push(k)
    }
  }
  log.info(`окружение входа (${shell}, ${Date.now() - started} мс): ${taken.join(', ') || 'ничего'}`)
}

/**
 * Системный прокси macOS (Настройки → Сеть) — для режима «из окружения», когда переменных нет. Возвращает
 * окружение с HTTPS_PROXY/NO_PROXY или пустое.
 */
export function systemProxyEnv(): Record<string, string> {
  if (process.platform !== 'darwin') return {}
  try {
    const out = execFileSync('/usr/sbin/scutil', ['--proxy'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] })
    const p = parseScutilProxy(out)
    return p.url ? { HTTPS_PROXY: p.url, NO_PROXY: p.noProxy } : {}
  } catch {
    return {}
  }
}

import { t } from '@efpat/shared/i18n'
import { GitError, runGit, type GitRunOptions } from './run'

/**
 * Клонирование с сервера: проверка адреса, имя папки, предпроверка доступа (`ls-remote`), сам `clone` со сторожем
 * тишины. Адрес — только ssh / scp-вид / https (без `ext::`, `fd::`, опций под видом адреса); подмодули не тянем
 * (их адреса задаёт чужой репозиторий), `protocol.ext` выключен.
 */

/** Разрешённый адрес клона. allowFile — только e2e (локальный bare-репозиторий вместо сервера). */
export function cloneUrlProblem(url: string, o: { allowFile?: boolean } = {}): string | null {
  const u = url.trim()
  if (!u) return t('Укажите адрес репозитория')
  // eslint-disable-next-line no-control-regex
  if (/[\s\u0000-\u001f\u007f]/.test(u)) return t('В адресе репозитория не должно быть пробелов и управляющих символов')
  if (u.startsWith('-')) return t('Адрес репозитория не может начинаться с «-»')
  if (/^(ext|fd)::/i.test(u) || /^[a-z][a-z0-9+.-]*::/i.test(u)) return t('Такой вид адреса не поддерживается: {url}', { url: u.slice(0, 120) })
  if (/^file:/i.test(u) || /^[A-Za-z]:[\\/]/.test(u) || /^[\\/]{2}/.test(u)) return o.allowFile ? null : t('Клонирование из папки на диске здесь не поддерживается — укажите адрес сервера')
  if (/^(ssh|git\+ssh|ssh\+git):\/\/[^/]+\/.+/i.test(u)) return null
  if (/^https:\/\/[^/]+\/.+/i.test(u)) return /^https:\/\/[^/@]*:[^/@]*@/i.test(u) ? t('Не вставляйте пароль или токен в адрес — вход по HTTPS спросит Git Credential Manager') : null
  if (/^http:\/\//i.test(u)) return t('Адрес по http:// не защищён — используйте https:// или ssh')
  if (/^[^@/\\:\s]+@[^@/\\:\s]{2,}:[^\\].*$/.test(u) || /^[^@/\\:\s]{2,}:[^\\/].*$/.test(u)) return null
  return t('Адрес репозитория не разобран: {url}', { url: u.slice(0, 120) })
}

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i

/** Имя папки клона: без символов, запрещённых в Windows, без точек и пробелов в конце, не зарезервированное имя. */
export function sanitizeRepoName(name: string): string {
  // eslint-disable-next-line no-control-regex
  let n = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-').replace(/[. ]+$/, '').trim().slice(0, 100)
  if (RESERVED.test(n.split('.')[0] ?? '')) n = `${n}_`
  return n || 'repo'
}

/** Имя папки по адресу: последняя часть пути без `.git`. */
export function repoNameFromUrl(url: string): string {
  const path = url.trim().replace(/[?#].*$/, '').replace(/\/+$/, '')
  const last = path.split(/[/:\\]/).pop() ?? ''
  return sanitizeRepoName(last.replace(/\.git$/i, ''))
}

/** Аргументы clone: ключи до подкоманды, адрес и папка — после «--». */
export function cloneArgs(url: string, dir: string): string[] {
  return ['-c', 'protocol.ext.allow=never', '-c', 'submodule.recurse=false', 'clone', '--progress', '--no-recurse-submodules', '--', url, dir]
}

export type RemoteProblem = 'HOST_KEY' | 'PUBLICKEY' | 'DNS' | 'TLS' | 'AUTH' | 'NOT_FOUND' | 'TIMEOUT' | 'CANCELLED' | 'OTHER'

/** Вид сетевой ошибки git по stderr — для понятной подсказки. */
export function classifyRemoteError(stderr: string, code?: string): RemoteProblem {
  if (code === 'CANCELLED') return 'CANCELLED'
  if (code === 'TIMEOUT') return 'TIMEOUT'
  if (/Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED|authenticity of host/i.test(stderr)) return 'HOST_KEY'
  if (/Permission denied \(publickey/i.test(stderr)) return 'PUBLICKEY'
  if (/Could not resolve host|Could not resolve hostname|Name or service not known|getaddrinfo/i.test(stderr)) return 'DNS'
  if (/SSL certificate problem|unable to get local issuer certificate|schannel|certificate verify failed/i.test(stderr)) return 'TLS'
  if (/Authentication failed|could not read Username|terminal prompts disabled|HTTP Basic: Access denied/i.test(stderr)) return 'AUTH'
  if (/Repository not found|not found|does not appear to be a git repository|could not be found or you don't have permission/i.test(stderr)) return 'NOT_FOUND'
  return 'OTHER'
}

export interface CloneRunOptions extends Pick<GitRunOptions, 'env' | 'gitPath' | 'signal'> {
  onProgress?: (line: string) => void
  /** нет вывода 30 с — подсказка (ждёт пароль ключа или подтверждение хоста?) */
  onIdle?: () => void
  idleWarnMs?: number
  /** нет вывода 120 с — отмена */
  idleKillMs?: number
}

/** Предпроверка: сервер доступен и отдаёт ветки (30 с). Ошибка — GitError с исходным stderr. */
export async function lsRemote(url: string, cwd: string, o: Pick<GitRunOptions, 'env' | 'gitPath' | 'signal'> = {}): Promise<void> {
  await runGit(['-c', 'protocol.ext.allow=never', 'ls-remote', '--heads', '--', url], { cwd, env: o.env, gitPath: o.gitPath, signal: o.signal, timeoutMs: 30_000 })
}

/** git clone в parent/dir с прогрессом и сторожем тишины. Папку при сбое убирает вызывающий. */
export async function cloneRepo(url: string, parent: string, dir: string, o: CloneRunOptions = {}): Promise<void> {
  const ac = new AbortController()
  const onAbort = () => ac.abort()
  o.signal?.addEventListener('abort', onAbort)
  let last = Date.now()
  let warned = false
  let idleKilled = false
  const watch = setInterval(() => {
    const quiet = Date.now() - last
    if (!warned && quiet >= (o.idleWarnMs ?? 30_000)) {
      warned = true
      o.onIdle?.()
    }
    if (quiet >= (o.idleKillMs ?? 120_000)) {
      idleKilled = true
      ac.abort()
    }
  }, 1000)
  try {
    await runGit(cloneArgs(url, dir), {
      cwd: parent,
      env: o.env,
      gitPath: o.gitPath,
      signal: ac.signal,
      onStderr: (chunk) => {
        last = Date.now()
        const line = chunk
          .split(/\r\n|\r|\n/)
          .map((s) => s.trim())
          .filter(Boolean)
          .pop()
        if (line) o.onProgress?.(line)
      },
    })
  } catch (e) {
    if (idleKilled) throw new GitError(t('Сервер не отвечал 2 минуты — клонирование остановлено'), 'TIMEOUT', null, (e as GitError).stderr ?? '')
    throw e
  } finally {
    clearInterval(watch)
    o.signal?.removeEventListener('abort', onAbort)
  }
}

/** Версия git (2.45.1 и новее закрывают уязвимости клонирования CVE-2024-32002/32004). */
export function gitVersionOk(versionText: string): boolean {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(versionText)
  if (!m) return true
  const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])]
  return a > 2 || (a === 2 && (b > 45 || (b === 45 && c >= 1)))
}

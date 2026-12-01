import type { ForgeKind } from '@efpat/shared/forge'
import { t } from '@efpat/shared/i18n'
import { ForgeError } from './http'

/** Адреса сервера: веб, API и (у GitHub) GraphQL. */
export interface ForgeEndpoint {
  kind: ForgeKind
  /** https://gitlab.example.com, https://github.com, https://ghe.example.com */
  baseUrl: string
  apiUrl: string
  graphqlUrl?: string
  /** хост веб-страниц и https-клонов (без порта, нижний регистр) */
  webHost: string
}

const GITHUB_HOSTS = new Set(['github.com', 'www.github.com', 'api.github.com'])

/**
 * Адрес сервера из того, что ввёл пользователь: только https (http — лишь 127.0.0.1 для e2e), без логина/пароля,
 * запроса и якоря; хвосты `/api/v4`, `/api/v3`, `/-/…` и завершающий `/` отрезаются. У GitLab сохраняется путь
 * (сервер на подпути), у GitHub Enterprise API — `…/api/v3`.
 */
export function forgeEndpoint(kind: ForgeKind, input: string, opts: { allowLoopbackHttp?: boolean } = {}): ForgeEndpoint {
  const raw = input.trim()
  let u: URL
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`)
  } catch {
    throw new ForgeError('VALIDATION_FAILED', t('Адрес сервера не разобран: {url}', { url: raw.slice(0, 200) }))
  }
  const loopback = u.hostname === '127.0.0.1' && u.protocol === 'http:' && !!opts.allowLoopbackHttp
  if (u.protocol !== 'https:' && !loopback) throw new ForgeError('VALIDATION_FAILED', t('Адрес сервера должен начинаться с https://'))
  if (u.username || u.password) throw new ForgeError('VALIDATION_FAILED', t('В адресе сервера не должно быть логина и пароля — токен вводится отдельно'))
  const host = u.hostname.toLowerCase()
  if (kind === 'github' && GITHUB_HOSTS.has(host)) {
    return { kind, baseUrl: 'https://github.com', apiUrl: 'https://api.github.com', graphqlUrl: 'https://api.github.com/graphql', webHost: 'github.com' }
  }
  let path = u.pathname.replace(/\/+$/, '')
  path = path.replace(/\/-(\/.*)?$/, '').replace(/\/api\/v[34](\/.*)?$/, '').replace(/\/(users\/sign_in|login|explore)$/, '')
  // GitHub Enterprise живёт в корне хоста; путь — это адрес репозитория, вставленный целиком
  if (kind === 'github') path = ''
  const baseUrl = `${u.protocol}//${u.host}${path}`
  if (kind === 'gitlab') return { kind, baseUrl, apiUrl: `${baseUrl}/api/v4`, webHost: host }
  return { kind, baseUrl, apiUrl: `${baseUrl}/api/v3`, graphqlUrl: `${baseUrl}/api/graphql`, webHost: host }
}

/** Страница создания токена с нужными правами (подсказка в форме подключения). */
export function tokenPageUrl(e: ForgeEndpoint): string {
  if (e.kind === 'gitlab') return `${e.baseUrl}/-/user_settings/personal_access_tokens?name=AI%20Code%20Lab&scopes=api`
  return `${e.baseUrl}/settings/tokens/new?description=AI%20Code%20Lab&scopes=repo`
}

/** Страница SSH-ключей пользователя на сервере (подсказка при «Permission denied (publickey)»). */
export function sshKeysPageUrl(e: Pick<ForgeEndpoint, 'kind' | 'baseUrl'>): string {
  return e.kind === 'gitlab' ? `${e.baseUrl}/-/user_settings/ssh_keys` : `${e.baseUrl}/settings/keys`
}

/**
 * Настройки прокси приложения. По умолчанию — из переменных окружения пользователя (HTTPS_PROXY / NO_PROXY), а если
 * их нет (запуск с ярлыка) — системный прокси Windows: прямые запросы к api.anthropic.com из офиса получают 403.
 * Системный читает main (`main/proxy.ts`), здесь — только разбор.
 */
export type ProxyMode = 'env' | 'manual' | 'direct'

export interface ProxySettings {
  mode: ProxyMode
  /** для mode=manual: http://host:port */
  url?: string
  /** дополнительные исключения (хосты, *.домен) */
  bypass: string[]
}

export interface EffectiveProxy {
  /** null — напрямую */
  url: string | null
  /** исключения в формате NO_PROXY (через запятую) */
  noProxy: string
}

export const DEFAULT_PROXY_SETTINGS: ProxySettings = { mode: 'env', bypass: [] }

function splitList(s: string | undefined): string[] {
  return (s ?? '')
    .split(/[,;\s]+/)
    .map((x) => x.trim())
    .filter(Boolean)
}

export function effectiveProxy(settings: ProxySettings, env: Record<string, string | undefined>): EffectiveProxy {
  const envNoProxy = splitList(env.NO_PROXY ?? env.no_proxy)
  const extra = settings.bypass
  const noProxy = Array.from(new Set([...envNoProxy, ...extra, 'localhost', '127.0.0.1', '::1'])).join(',')
  if (settings.mode === 'direct') return { url: null, noProxy }
  if (settings.mode === 'manual') return { url: settings.url?.trim() || null, noProxy }
  const url = env.HTTPS_PROXY ?? env.https_proxy ?? env.HTTP_PROXY ?? env.http_proxy
  return { url: url?.trim() || null, noProxy }
}

/**
 * Ответ Chromium `resolveProxy` («PROXY host:port; DIRECT», «HTTPS host:port», «DIRECT») → адрес прокси для дочерних
 * CLI. Берётся первый HTTP(S)-прокси; DIRECT раньше него или только SOCKS — null (напрямую).
 */
export function proxyFromResolve(s: string): string | null {
  for (const part of s.split(';')) {
    const m = /^\s*(PROXY|HTTPS)\s+([\w.-]+(?::\d{1,5})?)\s*$/i.exec(part)
    if (m) return `${m[1]!.toUpperCase() === 'HTTPS' ? 'https' : 'http'}://${m[2]}`
    if (/^\s*DIRECT\s*$/i.test(part)) return null
  }
  return null
}

/**
 * Исключения системного прокси Windows (ProxyOverride: «<local>;*.example.com;10.*») → записи NO_PROXY. «*.домен» → «.домен»,
 * имена и адреса — как есть; «<local>» (простые имена) и маски посреди адреса NO_PROXY не выражает — пропускаются.
 */
export function noProxyFromWindows(override: string): string[] {
  return splitList(override).flatMap((r) => {
    if (/^\*\.[\w-]+(\.[\w-]+)*$/.test(r)) return [r.slice(1)]
    if (/^[\w-]+(\.[\w-]+)*$/.test(r)) return [r]
    return []
  })
}

/**
 * Системный прокси macOS из вывода `scutil --proxy` — для режима `env`, когда переменных нет (приложение из Dock их
 * не видит). Только явный HTTP(S)-прокси; автонастройка (PAC) не разбирается — тогда напрямую, как без прокси.
 * Исключения — в формате NO_PROXY: `*.example.com` → `.example.com`.
 */
export function parseScutilProxy(text: string): { url: string | null; noProxy: string } {
  const val = (k: string) => new RegExp(`^\\s*${k}\\s*:\\s*(.+?)\\s*$`, 'm').exec(text)?.[1]
  const pick = (scheme: 'HTTPS' | 'HTTP') => {
    if (val(`${scheme}Enable`) !== '1') return null
    const host = val(`${scheme}Proxy`)
    if (!host || !/^[\w.-]+$/.test(host)) return null
    const port = val(`${scheme}Port`)
    return `http://${host}${port && /^\d+$/.test(port) ? `:${port}` : ''}`
  }
  const url = pick('HTTPS') ?? pick('HTTP')
  const list = /ExceptionsList\s*:\s*<array>\s*\{([\s\S]*?)\}/.exec(text)?.[1] ?? ''
  const exceptions = [...list.matchAll(/^\s*\d+\s*:\s*(\S+)\s*$/gm)].map((m) => m[1]!.replace(/^\*\./, '.'))
  return { url, noProxy: exceptions.join(',') }
}

/** NO_PROXY → правила обхода Chromium (".example.com" → "*.example.com", "<local>" для простых имён). */
export function chromiumBypassRules(noProxy: string): string {
  const rules = splitList(noProxy).map((h) => (h.startsWith('.') ? `*${h}` : h))
  return ['<local>', ...rules].join(';')
}

/** Окружение для дочерних CLI: выставляет или убирает прокси-переменные в обоих регистрах. */
export function applyProxyEnv(env: Record<string, string | undefined>, proxy: EffectiveProxy): void {
  for (const k of ['HTTPS_PROXY', 'HTTP_PROXY', 'https_proxy', 'http_proxy', 'NO_PROXY', 'no_proxy']) delete env[k]
  if (!proxy.url) return
  env.HTTPS_PROXY = env.https_proxy = proxy.url
  env.HTTP_PROXY = env.http_proxy = proxy.url
  env.NO_PROXY = env.no_proxy = proxy.noProxy
}

/** Совпадает ли хост со списком NO_PROXY (для ручных проверок). */
export function bypassesProxy(host: string, noProxy: string): boolean {
  const h = host.toLowerCase()
  return splitList(noProxy).some((rule) => {
    const r = rule.toLowerCase()
    if (r === '*') return true
    if (r.startsWith('*.')) return h.endsWith(r.slice(1))
    if (r.startsWith('.')) return h === r.slice(1) || h.endsWith(r)
    return h === r
  })
}

import { redactSecrets } from '@efpat/shared'
import type { ForgeKind } from '@efpat/shared/forge'
import { t } from '@efpat/shared/i18n'

/**
 * HTTP к API Git-сервера. Токен уходит только на адрес своего API: путь всегда относительный, итоговый адрес
 * сверяется с источником и префиксом API; перенаправления запрещены (токен не уедет на чужой хост); страницы
 * считаем сами, а не по ссылкам из ответа; ответ ограничен по размеру; одновременно — не больше 4 запросов.
 */

export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>

export class ForgeError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status?: number,
  ) {
    super(message)
  }
}

export interface ForgeHttpOptions {
  kind: ForgeKind
  apiUrl: string
  token: string
  fetch: Fetcher
  timeoutMs?: number
}

export interface ForgeResponse<T> {
  data: T
  headers: Headers
  status: number
}

export interface RequestOptions {
  query?: Record<string, string | number | boolean | undefined>
  body?: unknown
  signal?: AbortSignal
  /** ответ — текст (файл, журнал), а не JSON */
  raw?: boolean
  accept?: string
  /** предел ответа, байт */
  maxBytes?: number
}

const UA = 'ai-code-lab'
const JSON_LIMIT = 8 * 1024 * 1024
const MAX_PARALLEL = 4

/** Первые строки сообщения сервера (message / error) без токенов. */
function serverMessage(body: string): string {
  let msg = body
  try {
    const j = JSON.parse(body) as { message?: unknown; error?: unknown; error_description?: unknown }
    const m = j.message ?? j.error_description ?? j.error
    msg = typeof m === 'string' ? m : m ? JSON.stringify(m) : ''
  } catch {
    // не JSON (HTML страницы входа, прокси) — показывать нечего
    msg = /<html/i.test(body) ? '' : body
  }
  return redactSecrets(msg.replace(/\s+/g, ' ').trim()).slice(0, 300)
}

/** Чтение тела с пределом: огромный ответ не раздувает память main. */
async function readCapped(res: Response, max: number): Promise<string> {
  const len = Number(res.headers.get('content-length') ?? 0)
  if (len > max) throw new ForgeError('FORGE_TOO_LARGE', t('Ответ сервера слишком большой ({mb} МБ)', { mb: (len / 1048576).toFixed(1) }))
  if (!res.body) return await res.text()
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel().catch(() => undefined)
      throw new ForgeError('FORGE_TOO_LARGE', t('Ответ сервера слишком большой ({mb} МБ)', { mb: (size / 1048576).toFixed(1) }))
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

export class ForgeHttp {
  readonly origin: string
  private readonly prefix: string
  private running = 0
  private queue: (() => void)[] = []

  constructor(private readonly o: ForgeHttpOptions) {
    const u = new URL(o.apiUrl)
    this.origin = u.origin
    this.prefix = u.pathname.replace(/\/+$/, '')
  }

  /** Абсолютный адрес из относительного пути API; чужой источник или выход за префикс — ошибка. */
  url(path: string, query?: RequestOptions['query']): string {
    if (!path.startsWith('/') || path.startsWith('//') || /\/\.\.?(\/|$)/.test(path) || path.includes('://')) throw new ForgeError('BAD_REQUEST', `bad api path: ${path}`)
    const u = new URL(this.origin + this.prefix + path)
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined && v !== '') u.searchParams.set(k, String(v))
    if (u.origin !== this.origin || !u.pathname.startsWith(this.prefix + '/')) throw new ForgeError('BAD_REQUEST', `bad api path: ${path}`)
    return u.toString()
  }

  private headers(o: RequestOptions): Record<string, string> {
    const h: Record<string, string> = { 'User-Agent': UA }
    if (this.o.kind === 'gitlab') {
      h['PRIVATE-TOKEN'] = this.o.token
      h.Accept = o.accept ?? 'application/json'
    } else {
      h.Authorization = `Bearer ${this.o.token}`
      h.Accept = o.accept ?? 'application/vnd.github+json'
      h['X-GitHub-Api-Version'] = '2022-11-28'
    }
    if (o.body !== undefined) h['Content-Type'] = 'application/json'
    return h
  }

  private async slot<T>(fn: () => Promise<T>): Promise<T> {
    if (this.running >= MAX_PARALLEL) await new Promise<void>((r) => this.queue.push(r))
    this.running++
    try {
      return await fn()
    } finally {
      this.running--
      this.queue.shift()?.()
    }
  }

  async request<T>(method: string, path: string, o: RequestOptions = {}): Promise<ForgeResponse<T>> {
    const url = this.url(path, o.query)
    return this.slot(async () => {
      for (let attempt = 0; ; attempt++) {
        const timeout = AbortSignal.timeout(this.o.timeoutMs ?? 25_000)
        let res: Response
        try {
          res = await this.o.fetch(url, {
            method,
            headers: this.headers(o),
            body: o.body === undefined ? undefined : JSON.stringify(o.body),
            redirect: 'error',
            signal: o.signal ? AbortSignal.any([o.signal, timeout]) : timeout,
          })
        } catch (e) {
          throw this.networkError(e as Error, timeout.aborted)
        }
        // 429 (и вторичный предел GitHub — 403 с Retry-After): один короткий повтор
        const retryAfter = Number(res.headers.get('retry-after') ?? NaN)
        if ((res.status === 429 || (res.status === 403 && Number.isFinite(retryAfter))) && attempt === 0 && retryAfter >= 0 && retryAfter <= 5) {
          await res.body?.cancel().catch(() => undefined)
          await new Promise((r) => setTimeout(r, Math.max(1, retryAfter) * 1000))
          continue
        }
        const text = await readCapped(res, o.maxBytes ?? JSON_LIMIT)
        if (!res.ok) throw this.httpError(res, text)
        if (o.raw) return { data: text as T, headers: res.headers, status: res.status }
        try {
          return { data: (text ? JSON.parse(text) : null) as T, headers: res.headers, status: res.status }
        } catch {
          // HTML вместо JSON: страница входа SSO, прокси, не тот адрес
          throw new ForgeError('FORGE_NOT_API', t('Сервер ответил не данными API (страница входа или прокси?) — проверьте адрес сервера'), res.status)
        }
      }
    })
  }

  async get<T>(path: string, query?: RequestOptions['query'], o: Omit<RequestOptions, 'query'> = {}): Promise<T> {
    return (await this.request<T>('GET', path, { ...o, query })).data
  }

  /**
   * Список по страницам: номер следующей — из `x-next-page` (GitLab) или из наличия rel="next" (GitHub),
   * адрес строим сами. Не больше maxPages страниц — дальше `truncated`.
   */
  async pages<T>(path: string, query: RequestOptions['query'] = {}, opts: { perPage?: number; maxPages?: number; page?: number; signal?: AbortSignal } = {}): Promise<{ items: T[]; next?: number; truncated: boolean }> {
    const items: T[] = []
    let page = opts.page ?? 1
    const maxPages = opts.maxPages ?? 1
    for (let n = 0; n < maxPages; n++) {
      const r = await this.request<T[]>('GET', path, { query: { ...query, per_page: opts.perPage ?? 50, page }, signal: opts.signal })
      if (Array.isArray(r.data)) items.push(...r.data)
      const next = nextPage(r.headers, page)
      if (!next) return { items, truncated: false }
      page = next
    }
    return { items, next: page, truncated: true }
  }

  private networkError(e: Error, timedOut: boolean): ForgeError {
    if (timedOut || e.name === 'TimeoutError') return new ForgeError('FORGE_TIMEOUT', t('Сервер не ответил вовремя — проверьте сеть и прокси (для внутреннего сервера — исключения прокси)'))
    if (e.name === 'AbortError') return new ForgeError('CANCELLED', t('Отменено'))
    const msg = `${e.message} ${(e as Error & { cause?: { message?: string; code?: string } }).cause?.code ?? ''}`
    if (/redirect/i.test(msg)) return new ForgeError('FORGE_REDIRECT', t('Сервер перенаправил запрос — проверьте адрес сервера (https и корень сервера, без пути проекта)'))
    if (/CERT|certificate|SSL/i.test(msg)) return new ForgeError('FORGE_TLS', t('Сертификат сервера не принят: {message}', { message: redactSecrets(msg.trim()).slice(0, 200) }))
    return new ForgeError('FORGE_UNAVAILABLE', t('Сервер недоступен: {message}', { message: redactSecrets(msg.trim()).slice(0, 200) }))
  }

  private httpError(res: Response, body: string): ForgeError {
    const m = serverMessage(body)
    const tail = m ? ` (${m})` : ''
    const s = res.status
    if (s === 401) return new ForgeError('CREDENTIAL_INVALID', t('Токен не принят сервером — создайте новый и замените его в «Аккаунтах»') + tail, s)
    if (s === 403 && res.headers.get('x-ratelimit-remaining') === '0') {
      const reset = Number(res.headers.get('x-ratelimit-reset') ?? 0)
      return new ForgeError('FORGE_RATE_LIMITED', t('Исчерпан лимит запросов к серверу — до {time}', { time: reset ? new Date(reset * 1000).toLocaleTimeString() : '?' }), s)
    }
    if (s === 403 && /SAML/i.test(m)) return new ForgeError('FORGE_SSO', t('Организация требует подтвердить токен через SSO (SAML) — включите SSO для токена в настройках сервера'), s)
    if (s === 403) return new ForgeError('FORGE_FORBIDDEN', t('Нет прав на это действие у токена или пользователя') + tail, s)
    if (s === 404) return new ForgeError('FORGE_NOT_FOUND', t('Не найдено на сервере (или нет доступа)') + tail, s)
    if (s === 409) return new ForgeError('FORGE_CONFLICT', t('Сервер отклонил действие: состояние изменилось — обновите и попробуйте снова') + tail, s)
    if (s === 405 || s === 406 || s === 422) return new ForgeError('FORGE_REJECTED', t('Сервер отклонил действие') + tail, s)
    if (s === 429) return new ForgeError('FORGE_RATE_LIMITED', t('Слишком много запросов к серверу — подождите немного') + tail, s)
    return new ForgeError('FORGE_UNAVAILABLE', t('Сервер ответил ошибкой {status}', { status: s }) + tail, s)
  }
}

/** Номер следующей страницы или undefined. */
export function nextPage(headers: Headers, current: number): number | undefined {
  const gl = headers.get('x-next-page')
  if (gl !== null) return /^\d+$/.test(gl) && Number(gl) > current ? Number(gl) : undefined
  const link = headers.get('link') ?? ''
  return /rel="next"/.test(link) ? current + 1 : undefined
}

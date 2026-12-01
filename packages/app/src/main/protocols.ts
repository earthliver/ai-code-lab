import { net, protocol } from 'electron'
import { realpath } from 'node:fs/promises'
import { basename, extname, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { rendererCsp } from './security'
import { cspForFile, isDeniedName, withPicker } from './previewPolicy'
import type { PreviewRegistry } from './files'

export { previewCsp } from './previewPolicy'

/** Регистрировать до события ready. */
export function registerSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'app',
      privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, codeCache: true },
    },
    {
      scheme: 'efpat-preview',
      privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
    },
  ])
}

export function isInside(root: string, file: string): boolean {
  const r = resolve(root).toLowerCase()
  const f = resolve(file).toLowerCase()
  return f === r || f.startsWith(r.endsWith(sep) ? r : r + sep)
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.xml': 'application/xml',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
}

export function mimeOf(file: string): string {
  return MIME[extname(file).toLowerCase()] ?? 'application/octet-stream'
}

/** app://efpat/<путь> — собранный рендерер из out/renderer, только чтение, с CSP. */
export function handleAppProtocol(rendererDir: string): void {
  protocol.handle('app', async (request) => {
    const url = new URL(request.url)
    if (url.host !== 'efpat') return new Response('Not found', { status: 404 })
    let rel = decodeURIComponent(url.pathname)
    if (rel === '' || rel === '/') rel = '/index.html'
    const file = resolve(rendererDir, '.' + rel)
    if (!isInside(rendererDir, file)) return new Response('Forbidden', { status: 403 })
    const res = await net.fetch(pathToFileURL(file).toString())
    if (!res.ok) return new Response('Not found', { status: 404 })
    const headers = new Headers()
    headers.set('Content-Type', mimeOf(file))
    if (file.toLowerCase().endsWith('.html')) headers.set('Content-Security-Policy', rendererCsp())
    return new Response(res.body, { status: 200, headers })
  })
}

/**
 * efpat-preview://<токен>/<путь> — файлы папки-корня только на чтение, для превью HTML, картинок и PDF.
 * Корень — папка самого файла (не вся рабочая область). CSP и `nosniff` — на каждый ответ; скрипты
 * HTML-страницы живут в непрозрачном источнике (iframe без allow-same-origin) и читать соседние файлы
 * (fetch/XHR) не могут, а их сеть ограничена CSP. Символические ссылки за пределы корня отсекаются по realpath.
 */
export function handlePreviewProtocol(registry: PreviewRegistry, devOrigin?: string): void {
  const ancestors = ['app://efpat', devOrigin].filter(Boolean).join(' ')
  protocol.handle('efpat-preview', async (request) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response('Method not allowed', { status: 405 })
    const url = new URL(request.url)
    const entry = registry.get(url.host)
    if (!entry) return new Response('Not found', { status: 404 })
    const rel = decodeURIComponent(url.pathname)
    const file = resolve(entry.root, '.' + rel)
    if (!isInside(entry.root, file)) return new Response('Forbidden', { status: 403 })
    if (isDeniedName(basename(file))) return new Response('Forbidden', { status: 403 })
    // настоящий путь (без символических ссылок) тоже обязан быть внутри корня
    let real: string
    try {
      real = await realpath(file)
    } catch {
      return new Response('Not found', { status: 404 })
    }
    // корень — тоже настоящим путём: в macOS временные и многие рабочие папки идут через ссылку (/var → /private/var)
    const realRoot = await realpath(entry.root).catch(() => entry.root)
    if (!isInside(realRoot, real)) return new Response('Forbidden', { status: 403 })
    let res: Response
    try {
      res = await net.fetch(pathToFileURL(real).toString())
    } catch {
      return new Response('Not found', { status: 404 })
    }
    if (!res.ok) return new Response('Not found', { status: 404 })
    const headers = new Headers({ 'Content-Type': mimeOf(real), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
    const csp = cspForFile(real, entry.allowExternal, ancestors)
    if (csp) headers.set('Content-Security-Policy', csp)
    // «Выбрать элемент»: в HTML — скрипт выбора (CSP превью встроенные скрипты и так разрешает)
    if (url.searchParams.get('efpat-pick') === '1' && /\.html?$/i.test(real)) return new Response(withPicker(await res.text()), { status: 200, headers })
    return new Response(res.body, { status: 200, headers })
  })
}

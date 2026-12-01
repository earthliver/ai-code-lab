import { app, BrowserWindow, dialog, session, shell } from 'electron'
import { t } from '@efpat/shared/i18n'

/** Хосты, внешние ссылки на которые открываются в браузере без вопроса. */
const TRUSTED_EXTERNAL: RegExp[] = [
  /^claude\.ai$/,
  /^(.+\.)?claude\.com$/,
  /^(.+\.)?anthropic\.com$/,
  /^auth\.openai\.com$/,
  /^(.+\.)?chatgpt\.com$/,
  /^accounts\.x\.ai$/,
  /^(.+\.)?grok\.com$/,
  /^github\.com$/,
  // вход агентов в Microsoft 365 кодом устройства (microsoft.com/devicelogin)
  /^(.+\.)?microsoft\.com$/,
  /^login\.microsoftonline\.com$/,
]

export const APP_ORIGIN = 'app://efpat'

/**
 * CSP окна приложения. 'unsafe-inline' для стилей нужен Monaco; скрипты — только свои. 'wasm-unsafe-eval' — только
 * компиляция WebAssembly (Graphviz движка PlantUML, `markdown/plantuml.ts`): eval и new Function по-прежнему запрещены.
 */
export function rendererCsp(devOrigin?: string): string {
  const dev = devOrigin ? ` ${devOrigin}` : ''
  const devWs = devOrigin ? ` ${devOrigin.replace(/^http/, 'ws')}` : ''
  // в dev плагин React вставляет inline-скрипт для горячей перезагрузки
  const scriptDev = devOrigin ? ` 'unsafe-inline'${dev}` : ''
  return [
    "default-src 'none'",
    `script-src 'self' 'wasm-unsafe-eval'${scriptDev}`,
    `style-src 'self' 'unsafe-inline'${dev}`,
    `img-src 'self' data: blob: efpat-preview:${dev}`,
    `font-src 'self' data:${dev}`,
    `worker-src 'self' blob:${dev}`,
    `connect-src 'self'${dev}${devWs}`,
    'frame-src efpat-preview:',
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ')
}

export function isAppUrl(url: string, devOrigin?: string): boolean {
  return url.startsWith(`${APP_ORIGIN}/`) || (!!devOrigin && url.startsWith(`${devOrigin}/`))
}

export async function openExternalSafe(
  url: string,
  parent?: BrowserWindow | null,
  /** спросить и про доверенный адрес: переход начат не человеком в окне приложения, а страницей превью */
  opts: { ask?: boolean } = {},
): Promise<{ opened: boolean; reason?: string }> {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return { opened: false, reason: t('Некорректный адрес') }
  }
  if (parsed.protocol !== 'https:') return { opened: false, reason: t('Открываются только ссылки https') }
  const trusted = TRUSTED_EXTERNAL.some((re) => re.test(parsed.hostname))
  if (!trusted || opts.ask) {
    const options = {
      type: 'question' as const,
      buttons: [t('Открыть'), t('Отмена')],
      defaultId: 1,
      cancelId: 1,
      title: t('Внешняя ссылка'),
      message: t('Открыть ссылку в браузере?'),
      detail: parsed.toString(),
    }
    const res = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options)
    if (res.response !== 0) return { opened: false, reason: t('Отменено') }
  }
  await shell.openExternal(parsed.toString())
  return { opened: true }
}

/** Запреты на уровне всех webContents: навигация, новые окна, webview. */
export function hardenWebContents(devOrigin?: string): void {
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-navigate', (event, url) => {
      if (!isAppUrl(url, devOrigin)) event.preventDefault()
    })
    contents.on('will-attach-webview', (event) => event.preventDefault())
    // фреймы превью: переходы только внутри своего efpat-preview, ссылки https — во внешний браузер, и всегда с вопросом:
    // переход может начать сам скрипт страницы (адрес с её содержимым в запросе), а не щелчок человека
    contents.on('will-frame-navigate', (event) => {
      if (event.isMainFrame) return
      const url = event.url
      if (url.startsWith('efpat-preview://') || url === 'about:blank' || url.startsWith('about:srcdoc')) return
      event.preventDefault()
      if (url.startsWith('https:')) void openExternalSafe(url, BrowserWindow.fromWebContents(contents), { ask: true })
    })
    contents.setWindowOpenHandler(({ url }) => {
      if (url.startsWith('https:')) void openExternalSafe(url, BrowserWindow.fromWebContents(contents))
      return { action: 'deny' }
    })
  })
}

/** Разрешения и CSP для сессии по умолчанию. */
export function hardenSession(devOrigin?: string): void {
  const ses = session.defaultSession
  const allowed = new Set(['clipboard-sanitized-write'])
  ses.setPermissionRequestHandler((wc, permission, callback) => {
    callback(allowed.has(permission) && isAppUrl(wc.getURL(), devOrigin))
  })
  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
    return allowed.has(permission) && (requestingOrigin === APP_ORIGIN || requestingOrigin === devOrigin)
  })
  if (devOrigin) {
    const csp = rendererCsp(devOrigin)
    ses.webRequest.onHeadersReceived({ urls: [`${devOrigin}/*`] }, (details, callback) => {
      const headers = { ...details.responseHeaders }
      if (details.resourceType === 'mainFrame') headers['Content-Security-Policy'] = [csp]
      callback({ responseHeaders: headers })
    })
  }
}

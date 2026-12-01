import { useEffect, useRef, useState } from 'react'
import { t } from '@efpat/shared/i18n'
import { pickedFrom, pickPromptText } from '../../chat/pickText'
import { sendTextToChat } from '../../chat/sendToChat'
import { invoke } from '../../ipc'
import { onFsChanged } from '../../files/fsEvents'
import { basename, dirname, isInside, relativeUrlPath } from '../../files/paths'

function usePreviewOrigin(root: string, allowExternal: boolean): string | null {
  const [origin, setOrigin] = useState<string | null>(null)
  useEffect(() => {
    setOrigin(null)
    void invoke('preview.register', { root, allowExternal }).then((r) => setOrigin(r.origin))
  }, [root, allowExternal])
  return origin
}

/**
 * Превью HTML: файлы папки отдаёт протокол efpat-preview (только чтение). Песочница **без
 * allow-same-origin** — страница в непрозрачном источнике: скрипты отчётов (графики) работают, но
 * прочитать соседние файлы через fetch/XHR не могут, а их сеть ограничена CSP (внешняя — по галочке).
 * Без allow-popups/forms/modals/downloads: ни новых окон, ни скрытой отправки форм.
 */
export function HtmlPreview({ path, root, allowExternal, pick = false }: { path: string; root: string; allowExternal: boolean; pick?: boolean }) {
  const origin = usePreviewOrigin(root, allowExternal)
  const [rev, setRev] = useState(0)
  // «Выбрать элемент» (кнопка в панели редактора): страница перезагружается со скриптом выбора (efpat-pick=1),
  // щелчок по элементу — в поле ввода чата
  const frame = useRef<HTMLIFrameElement>(null)
  useEffect(() => {
    if (!pick) return
    const onMessage = (e: MessageEvent) => {
      // только из своего iframe и только строки — подделка страницей даёт лишь текст в поле ввода
      if (e.source !== frame.current?.contentWindow) return
      const picked = pickedFrom(e.data)
      if (picked) sendTextToChat(pickPromptText(basename(path), picked))
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [pick, path])
  useEffect(() => {
    const dir = dirname(path)
    let timer: number | undefined
    return onFsChanged((paths) => {
      if (!paths.some((p) => isInside(dir, p))) return
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setRev((r) => r + 1), 300)
    })
  }, [path])
  if (!origin) return null
  const query = [rev ? `r=${rev}` : '', pick ? 'efpat-pick=1' : ''].filter(Boolean).join('&')
  const src = `${origin}/${relativeUrlPath(root, path)}${query ? `?${query}` : ''}`
  return <iframe ref={frame} key={`${rev}|${pick}`} className="html-preview" title={basename(path)} src={src} sandbox="allow-scripts" />
}

/** Кнопка «Выбрать элемент» для панели редактора над превью HTML. */
export function PickButton({ pick, onToggle }: { pick: boolean; onToggle: () => void }) {
  return (
    <button
      className={`btn small html-pick-btn${pick ? ' primary' : ''}`}
      title={pick ? t('Выбор элемента: щелчок по элементу страницы — в поле ввода чата. Нажмите ещё раз, чтобы выйти') : t('Выбрать элемент страницы и отдать агенту в чат')}
      onClick={onToggle}
    >
      <i className="codicon codicon-inspect" /> {pick ? t('Выбор элемента…') : t('Выбрать элемент')}
    </button>
  )
}

export function ImageView({ path, root }: { path: string; root: string }) {
  const origin = usePreviewOrigin(root, false)
  const [fit, setFit] = useState(true)
  const [dims, setDims] = useState<string>('')
  if (!origin) return null
  return (
    <div className={`image-view${fit ? ' fit' : ''}`} onClick={() => setFit((f) => !f)} title={fit ? t('Щелчок — реальный размер') : t('Щелчок — вписать в окно')}>
      <img
        src={`${origin}/${relativeUrlPath(root, path)}`}
        alt={basename(path)}
        onLoad={(e) => setDims(`${e.currentTarget.naturalWidth} × ${e.currentTarget.naturalHeight}`)}
      />
      {dims && <div className="image-dims">{dims}</div>}
    </div>
  )
}

export function PdfView({ path, root }: { path: string; root: string }) {
  const origin = usePreviewOrigin(root, false)
  if (!origin) return null
  return <iframe className="html-preview" title={basename(path)} src={`${origin}/${relativeUrlPath(root, path)}`} />
}

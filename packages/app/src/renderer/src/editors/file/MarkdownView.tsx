import { useEffect, useRef, useState } from 'react'
import { invoke } from '../../ipc'
import { renderMarkdown } from '../../markdown/render'
import { enhance } from '../../markdown/enhance'
import { useApp } from '../../state/app'
import type { Doc } from '../../files/documents'
import { subscribeDoc } from '../../files/documents'
import { dirname, relativeUrlPath, resolveRelative } from '../../files/paths'
import { linkBases, openLink, showLinkMenu, showLinkPath } from '../../files/openLink'
import { scrollToTop } from '../../workbench/scroll'
import { useSelectionOverlay } from '../selectionPort'

const XLINK = 'http://www.w3.org/1999/xlink'


export function MarkdownView({ doc, root, panelId }: { doc: Doc; root: string; panelId?: string }) {
  const host = useRef<HTMLDivElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  // строки исходника на блоках: выделение в просмотре → строки файла («Спросить ИИ о выделенном»)
  const [html, setHtml] = useState(() => renderMarkdown(doc.model.getValue(), { lines: true }))
  const [origin, setOrigin] = useState<string | null>(null)
  const themeKind = useApp((s) => s.themeKind)
  // стиль меняет подсветку блоков кода, даже если светлая/тёмная та же
  const themeId = useApp((s) => s.themeId)

  useEffect(() => {
    void invoke('preview.register', { root, allowExternal: false }).then((r) => setOrigin(r.origin))
  }, [root])

  useEffect(() => {
    let t: number | undefined
    const unsub = subscribeDoc(doc.path, () => {
      window.clearTimeout(t)
      t = window.setTimeout(() => setHtml(renderMarkdown(doc.model.getValue(), { lines: true })), 200)
    })
    return () => {
      unsub()
      window.clearTimeout(t)
    }
  }, [doc])

  useEffect(() => {
    const el = host.current
    if (!el || !origin) return
    el.innerHTML = html
    const baseDir = dirname(doc.path)
    for (const img of el.querySelectorAll('img')) {
      const src = img.getAttribute('src') ?? ''
      if (!src || /^(https?:|data:|efpat-preview:)/i.test(src)) continue
      img.src = `${origin}/${relativeUrlPath(root, resolveRelative(baseDir, src.split(/[?#]/)[0]!))}`
    }
    void enhance(el, themeKind)
  }, [html, origin, themeKind, themeId, doc.path, root])

  // «Спросить ИИ о выделенном»: Ctrl+I, кнопка над выделением, меню правой кнопки
  const ask = useSelectionOverlay(scroller, () => (host.current ? { kind: 'preview', el: host.current, doc } : null), panelId)

  // щелчок по любому элементу с адресом глушим (иначе <area href> и подобные уводят само окно приложения);
  // своим путём открываются только ссылки <a>, в том числе в SVG
  const onClick = (e: React.MouseEvent) => {
    const a = (e.target as Element).closest('a, [href]')
    if (!a) return
    e.preventDefault()
    if (a.localName !== 'a') return
    const href = a.getAttribute('href') ?? a.getAttributeNS(XLINK, 'href') ?? ''
    if (!href) return
    if (href.startsWith('#')) {
      // id в разметке — с приставкой user-content- (render.ts); ссылка бывает и с ней, и без
      const id = CSS.escape(decodeURIComponent(href.slice(1)))
      const target = host.current?.querySelector(`[id="user-content-${id}"], [id="${id}"]`)
      if (target) scrollToTop(target)
      return
    }
    // веб-адрес — в браузер, файл — как выбрано в настройках; относительная ссылка — от папки документа
    void openLink(href, linkBases(dirname(doc.path)))
  }
  // правая кнопка по ссылке — меню ссылки (оба способа открыть, показать в проводнике), иначе — меню выделения
  const onContextMenu = (e: React.MouseEvent) => {
    const a = (e.target as Element).closest('a')
    const href = a?.getAttribute('href') ?? a?.getAttributeNS(XLINK, 'href') ?? ''
    if (href && !href.startsWith('#') && showLinkMenu(e, href, linkBases(dirname(doc.path)))) return
    ask.onContextMenu(e)
  }
  // средняя кнопка открыла бы ссылку новым окном, отправка формы — перешла бы по адресу: только глушим
  const onAuxClick = (e: React.MouseEvent) => {
    if ((e.target as Element).closest('a, [href]')) e.preventDefault()
  }

  return (
    <div ref={scroller} className="markdown-scroll scroll-y">
      <div
        ref={host}
        className="markdown-body"
        onClick={onClick}
        onAuxClick={onAuxClick}
        // ссылку не вытащить на рабочий стол ярлыком на локальный путь (тянут и выделенный текст — тогда цель не элемент)
        onDragStart={(e) => {
          if (e.target instanceof Element && e.target.closest('a, [href]')) e.preventDefault()
        }}
        // настоящий путь — в подсказке ссылки: её текст от адреса не зависит
        onMouseOver={(e) => {
          // тот же адрес, что откроет щелчок: у ссылки внутри SVG он бывает в xlink:href
          const a = (e.target as Element).closest('a')
          const href = a?.getAttribute('href') ?? a?.getAttributeNS(XLINK, 'href')
          if (a && href && !href.startsWith('#')) showLinkPath(a, href, linkBases(dirname(doc.path)))
        }}
        onSubmit={(e) => e.preventDefault()}
        onMouseUp={ask.onMouseUp}
        onKeyUp={ask.onKeyUp}
        onContextMenu={onContextMenu}
      />
      {ask.button}
    </div>
  )
}

import { useEffect, useMemo, useRef, useState } from 'react'
import { t } from '@efpat/shared/i18n'
import { renderMarkdown } from '../markdown/render'
import { enhance } from '../markdown/enhance'
import { invoke } from '../ipc'
import { useApp } from '../state/app'
import { scrollToTop } from '../workbench/scroll'
import type { EditorProps } from '../editors/registry'
import { helpImage, helpMarkdown, openHelp, useHelpNav } from './docs'
import { linkTarget, type HelpDocId } from './source'

interface TocEntry {
  id: string
  text: string
  level: 2 | 3
}

/** масштаб снимков экрана: пикселей картинки на пиксель окна */
const SHOT_SCALE = 2

/** id заголовка после DOMPurify — с приставкой user-content- (SANITIZE_NAMED_PROPS) */
const headingId = (anchor: string) => `user-content-${anchor}`

/**
 * Руководство и «Что нового»: Markdown из сборки (help/*.md) со снимками экрана, оглавление слева. Ссылки — на главы,
 * на другой документ справки и https наружу; картинка по щелчку открывается целиком.
 */
function HelpDoc({ doc }: { doc: HelpDocId }) {
  const themeKind = useApp((s) => s.themeKind)
  const version = useApp((s) => s.info?.versions.app)
  const target = useHelpNav((s) => s.target)
  const html = useMemo(() => renderMarkdown(helpMarkdown(doc), { html: false }), [doc])
  const bodyRef = useRef<HTMLDivElement>(null)
  const [toc, setToc] = useState<TocEntry[]>([])
  const [active, setActive] = useState<string | null>(null)
  const [zoom, setZoom] = useState<{ src: string; alt: string; width: number } | null>(null)

  // глава ищется в своей вкладке: у разделённой вкладки справки те же id есть и в соседней
  const reveal = (anchor: string, smooth = true) => {
    const el = bodyRef.current?.querySelector(`[id="${CSS.escape(headingId(anchor))}"]`)
    if (el) scrollToTop(el, { offset: 12, smooth })
  }

  useEffect(() => {
    const root = bodyRef.current
    if (!root) return
    root.innerHTML = html
    // картинки — только из сборки; одна в абзаце — снимок с подписью
    for (const img of [...root.querySelectorAll('img')]) {
      const url = helpImage(img.getAttribute('src') ?? '')
      if (!url) {
        img.remove()
        continue
      }
      img.setAttribute('src', url)
      img.classList.add('help-shot')
      // снимки сняты с масштабом ×2 (e2e/guide-shots.ts): в тексте — в свою величину, дальше ограничивает max-width
      img.addEventListener('load', () => (img.style.width = `${img.naturalWidth / SHOT_SCALE}px`), { once: true })
      const p = img.parentElement
      const alt = img.getAttribute('alt') ?? ''
      if (p?.tagName === 'P' && p.childNodes.length === 1 && alt) {
        const fig = document.createElement('figure')
        fig.className = 'help-figure'
        const cap = document.createElement('figcaption')
        cap.textContent = alt
        p.replaceWith(fig)
        fig.append(img, cap)
      }
    }
    setToc(
      [...root.querySelectorAll('h2[id], h3[id]')].map((h) => ({
        id: h.id.replace(/^user-content-/, ''),
        text: h.textContent ?? '',
        level: h.tagName === 'H2' ? 2 : 3,
      })),
    )
    void enhance(root, themeKind)
  }, [html, themeKind])

  // переход к главе: сразу, без плавной прокрутки; снимки выше главы догружаются и сдвигают её — пока они грузятся
  // (до 2 с), глава возвращается наверх
  const pending = useRef<{ anchor: string; until: number } | null>(null)
  const go = (anchor: string) => {
    pending.current = { anchor, until: Date.now() + 2000 }
    reveal(anchor, false)
  }
  // переход из «Что нового», палитры или другой вкладки справки
  useEffect(() => {
    if (!target || target.doc !== doc) return
    if (target.anchor) requestAnimationFrame(() => go(target.anchor!))
    else bodyRef.current?.closest('.help-scroll')?.scrollTo({ top: 0 })
  }, [target, doc, html])
  useEffect(() => {
    const root = bodyRef.current
    if (!root) return
    const onLoad = () => {
      const p = pending.current
      if (p && Date.now() < p.until) reveal(p.anchor, false)
    }
    root.addEventListener('load', onLoad, true)
    return () => root.removeEventListener('load', onLoad, true)
  }, [])

  // глава, которую сейчас читают, — подсветка в оглавлении
  useEffect(() => {
    const root = bodyRef.current
    const box = root?.closest('.help-scroll')
    if (!root || !box) return
    const onScroll = () => {
      const top = box.getBoundingClientRect().top + 24
      let cur: string | null = null
      for (const h of root.querySelectorAll('h2[id], h3[id]')) {
        if (h.getBoundingClientRect().top > top) break
        cur = h.id.replace(/^user-content-/, '')
      }
      setActive(cur)
    }
    onScroll()
    box.addEventListener('scroll', onScroll, { passive: true })
    return () => box.removeEventListener('scroll', onScroll)
  }, [toc])

  return (
    <div className="help-doc">
      {toc.length > 2 && (
        <nav className="help-toc scroll-y" aria-label={t('Содержание')}>
          <div className="help-toc-head">{t('Содержание')}</div>
          {toc.map((e) => (
            <button key={e.id} className={`help-toc-row l${e.level}${active === e.id ? ' active' : ''}`} onClick={() => go(e.id)}>
              {e.text}
            </button>
          ))}
        </nav>
      )}
      <div className="help-scroll scroll-y">
        {doc === 'whats-new' && version && <div className="help-version">{t('Установлена версия {version}', { version })}</div>}
        <div
          ref={bodyRef}
          className="markdown-body help-body"
          onClick={(e) => {
            const img = (e.target as HTMLElement).closest('img.help-shot') as HTMLImageElement | null
            if (img) {
              setZoom({ src: img.src, alt: img.alt, width: img.naturalWidth / SHOT_SCALE })
              return
            }
            const a = (e.target as HTMLElement).closest('a')
            if (!a) return
            e.preventDefault()
            const link = linkTarget(a.getAttribute('href') ?? '')
            if (!link) return
            if (link.kind === 'anchor') go(link.anchor)
            else if (link.kind === 'doc') {
              if (link.doc === doc && link.anchor) go(link.anchor)
              else openHelp(link.doc, link.anchor)
            } else void invoke('shell.openExternal', { url: link.url })
          }}
        />
      </div>
      {zoom && (
        <div className="help-zoom" role="dialog" aria-label={zoom.alt} tabIndex={-1} ref={(el) => el?.focus()} onClick={() => setZoom(null)} onKeyDown={(e) => e.key === 'Escape' && setZoom(null)}>
          <img src={zoom.src} alt={zoom.alt} style={{ width: zoom.width }} />
        </div>
      )}
    </div>
  )
}

export const GuideEditor = (_props: EditorProps<object>) => <HelpDoc doc="guide" />
export const WhatsNewEditor = (_props: EditorProps<object>) => <HelpDoc doc="whats-new" />

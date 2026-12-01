import { useEffect, useMemo, useRef } from 'react'
import { renderMarkdown } from '../markdown/render'
import { enhance } from '../markdown/enhance'
import { invoke } from '../ipc'
import { useApp } from '../state/app'

/**
 * Markdown с сервера (описание запроса, комментарии): его пишет кто угодно. HTML не допускается (html:false +
 * DOMPurify), относительные ссылки — от адреса проекта, кликабельны только https (через openExternalSafe: чужой хост
 * спросит), локальных путей нет (в чатах `C:\…` открывает файл — здесь нельзя), картинки — ссылками.
 */
export function SafeMarkdown({ text, base, lines }: { text: string; base: string; lines?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const themeKind = useApp((s) => s.themeKind)
  // lines — строки исходника на блоках: выделение в просмотре → строки файла («Спросить ИИ о выделенном»)
  const html = useMemo(() => renderMarkdown(text, { html: false, lines }), [text, lines])
  useEffect(() => {
    const root = ref.current
    if (!root) return
    root.innerHTML = html
    const origin = (() => {
      try {
        return new URL(base)
      } catch {
        return null
      }
    })()
    const resolve = (href: string): string | null => {
      try {
        const u = origin ? new URL(href, href.startsWith('/') ? origin.origin : `${origin.href.replace(/\/?$/, '/')}`) : new URL(href)
        return u.protocol === 'https:' ? u.toString() : null
      } catch {
        return null
      }
    }
    for (const a of [...root.querySelectorAll('a')]) {
      const url = resolve(a.getAttribute('href') ?? '')
      if (url) {
        a.setAttribute('href', url)
        a.setAttribute('title', url)
      } else a.removeAttribute('href')
    }
    for (const img of [...root.querySelectorAll('img')]) {
      const url = resolve(img.getAttribute('src') ?? '')
      const link = document.createElement('a')
      link.textContent = `🖼 ${img.getAttribute('alt') || url || ''}`
      if (url) link.setAttribute('href', url)
      img.replaceWith(link)
    }
    void enhance(root, themeKind)
  }, [html, base, themeKind])
  return (
    <div
      ref={ref}
      className="markdown-body forge-md"
      onClick={(e) => {
        const a = (e.target as HTMLElement).closest('a')
        if (!a) return
        e.preventDefault()
        const href = a.getAttribute('href') ?? ''
        if (/^https:\/\//i.test(href)) void invoke('shell.openExternal', { url: href })
      }}
    />
  )
}

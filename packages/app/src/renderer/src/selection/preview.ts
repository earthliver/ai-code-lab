// Выделение в просмотре Markdown → строки файла: у блоков разметки есть data-line / data-line-end (markdown/render.ts,
// `lines: true`). Модели уходит исходник этих строк — агент правит Markdown, а не отрисованный HTML.
import { isDirty, type Doc } from '../files/documents'
import type { TextSelection } from './prompt'

/** Блок с номерами строк, в котором лежит узел; между блоками — ближайший блок перед ним. */
function blockOf(node: Node, host: HTMLElement): HTMLElement | null {
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement
  const hit = el?.closest<HTMLElement>('[data-line]')
  if (hit && host.contains(hit)) return hit
  for (let cur: Element | null = el; cur && cur !== host; cur = cur.parentElement)
    for (let s = cur.previousElementSibling; s; s = s.previousElementSibling) {
      const all = s.matches('[data-line]') ? [s] : [...s.querySelectorAll('[data-line]')]
      const last = all[all.length - 1]
      if (last) return last as HTMLElement
    }
  return host.querySelector<HTMLElement>('[data-line]')
}

/** Исходник: сколько строк и текст строк start..end (с 1, включительно). */
interface Source {
  lineCount: number
  lines(start: number, end: number): string
}

/** Выделение окна внутри `host` → строки исходника; вне просмотра или пустое — null. */
function selectedLines(host: HTMLElement, src: Source): Pick<TextSelection, 'startLine' | 'endLine' | 'text' | 'shown'> | null {
  const sel = window.getSelection()
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null
  const range = sel.getRangeAt(0)
  if (!host.contains(range.commonAncestorContainer)) return null
  const a = blockOf(range.startContainer, host)
  const b = blockOf(range.endContainer, host)
  if (!a || !b) return null
  const start = Math.max(1, Math.min(Number(a.dataset.line), Number(b.dataset.line)))
  const end = Math.min(src.lineCount, Math.max(Number(a.dataset.lineEnd), Number(b.dataset.lineEnd)))
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null
  const text = src.lines(start, end)
  const flat = (s: string) => s.replace(/\s+/g, ' ').trim()
  const shown = flat(sel.toString())
  return {
    startLine: start,
    endLine: end,
    text,
    // выделили часть блока — модели говорится, какую именно
    ...(shown && shown.length < flat(text).length * 0.8 ? { shown: shown.length > 300 ? `${shown.slice(0, 300)}…` : shown } : {}),
  }
}

/** Выделение окна внутри `host` (просмотр файла `doc`) как фрагмент файла; вне просмотра или пустое — null. */
export function previewSelection(host: HTMLElement, doc: Doc): TextSelection | null {
  const model = doc.model
  const hit = selectedLines(host, {
    lineCount: model.getLineCount(),
    lines: (start, end) => model.getValueInRange({ startLineNumber: start, startColumn: 1, endLineNumber: end, endColumn: model.getLineMaxColumn(end) }),
  })
  if (!hit) return null
  return { ...hit, path: doc.path, language: 'markdown', dirty: isDirty(doc), kind: 'preview', ...(doc.readOnly ? { readOnly: true } : {}) }
}

/**
 * Выделение в просмотре Markdown, у которого нет открытого документа, а есть только текст (файл с сервера Git):
 * строки — из `text`. `path` — подпись файла для модели, `version` — ветка или коммит.
 */
export function textPreviewSelection(host: HTMLElement, text: string, file: { path: string; version: string; server: true }): TextSelection | null {
  const all = text.split(/\r\n?|\n/)
  const hit = selectedLines(host, { lineCount: all.length, lines: (start, end) => all.slice(start - 1, end).join('\n') })
  if (!hit) return null
  return { ...hit, path: file.path, language: 'markdown', dirty: false, kind: 'preview', readOnly: true, version: file.version, server: true }
}

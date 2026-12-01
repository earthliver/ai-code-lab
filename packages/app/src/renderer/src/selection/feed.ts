// Выделение в ленте чата и транскрипта («Спросить ИИ о выделенном» не только в файлах — просьба пользователя
// 17.11.2026). Выделены целые блоки одного ответа — модели уходит их исходник Markdown (таблица остаётся таблицей, код —
// кодом): ответ рисует MarkdownText со строками исходника на блоках (`data-line`), а текст ответа лежит в
// `markdownSources`. Часть абзаца, запрос пользователя, вывод инструмента — текст как на экране.
import type { ChatSelection } from './prompt'

/** Исходник Markdown у отрисованного ответа (`.chat-md`): пишет MarkdownText, читает выделение. */
export const markdownSources = new WeakMap<Element, string>()

const elementOf = (n: Node): Element | null => (n.nodeType === Node.ELEMENT_NODE ? (n as Element) : n.parentElement)

/** Длина без пробелов и переносов: у выделения окна между ячейками таблицы табуляции, у Range — ничего. */
const bare = (s: string) => s.replace(/\s+/g, '').length

/** Ближайший блок со строками исходника внутри ответа `md`. */
function blockIn(n: Node, md: Element): HTMLElement | null {
  const hit = elementOf(n)?.closest<HTMLElement>('[data-line]')
  return hit && md.contains(hit) ? hit : null
}

/** Исходник выделенного, если выделены целые блоки одного ответа; иначе null. */
function markdownOf(range: Range, shown: string): string | null {
  const md = elementOf(range.startContainer)?.closest('.chat-md')
  if (!md || md !== elementOf(range.endContainer)?.closest('.chat-md')) return null
  const src = markdownSources.get(md)
  const a = blockIn(range.startContainer, md)
  const b = blockIn(range.endContainer, md)
  if (!src || !a || !b) return null
  const start = Math.min(Number(a.dataset.line), Number(b.dataset.line))
  const end = Math.max(Number(a.dataset.lineEnd), Number(b.dataset.lineEnd))
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 1 || end < start) return null
  // выделена часть блока — модели то, что выделено на экране, а не весь абзац
  const whole = document.createRange()
  whole.setStartBefore(a)
  whole.setEndAfter(b)
  if (bare(shown) < bare(whole.toString()) * 0.9) return null
  return src
    .split(/\r\n?|\n/)
    .slice(start - 1, end)
    .join('\n')
}

/** Чей текст под узлом: запрос пользователя, ответ модели или прочее (инструменты, мысли, уведомления). */
function roleOf(n: Node): 'user' | 'assistant' | null {
  const el = elementOf(n)
  if (!el) return null
  if (el.closest('.chat-prompt')) return 'user'
  return el.closest('.chat-md') && !el.closest('.tool-card') ? 'assistant' : null
}

/** Выделение окна внутри ленты `host`; вне её или пустое — null. */
export function feedSelection(host: HTMLElement, origin: Pick<ChatSelection, 'title' | 'cwd' | 'here'>): ChatSelection | null {
  const sel = window.getSelection()
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null
  const range = sel.getRangeAt(0)
  if (!host.contains(range.commonAncestorContainer)) return null
  const shown = sel.toString().replace(/\s+$/, '')
  if (!shown.trim()) return null
  const a = roleOf(range.startContainer)
  const from = a && a === roleOf(range.endContainer) ? a : 'mixed'
  const md = from === 'assistant' ? markdownOf(range, shown) : null
  return { kind: 'chat', text: md ?? shown, markdown: md !== null, from, ...origin }
}

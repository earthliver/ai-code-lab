import MarkdownIt from 'markdown-it'
import type { StateCore } from 'markdown-it'
import DOMPurify from 'dompurify'
import { slugify } from './slug'
import { sourceLines } from './sourceLines'
import { fileUrlToPath } from './linkTarget'

export { slugify }

function taskLists(state: StateCore): void {
  const tokens = state.tokens
  for (let i = 2; i < tokens.length; i++) {
    const t = tokens[i]!
    if (t.type !== 'inline' || tokens[i - 1]!.type !== 'paragraph_open' || tokens[i - 2]!.type !== 'list_item_open') continue
    const m = /^\[([ xX])\]\s+/.exec(t.content)
    if (!m) continue
    const first = t.children?.[0]
    if (first?.type === 'text') first.content = first.content.replace(/^\[([ xX])\]\s+/, '')
    const cb = new state.Token('html_inline', '', 0)
    cb.content = `<input type="checkbox" disabled${m[1] !== ' ' ? ' checked' : ''}> `
    t.children?.unshift(cb)
    tokens[i - 2]!.attrJoin('class', 'task-list-item')
  }
}

function headingIds(state: StateCore): void {
  const seen = new Map<string, number>()
  const tokens = state.tokens
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!
    if (t.type !== 'heading_open') continue
    const inline = tokens[i + 1]
    const base = slugify(inline?.content ?? '')
    if (!base) continue
    const n = seen.get(base) ?? 0
    seen.set(base, n + 1)
    t.attrSet('id', n ? `${base}-${n}` : base)
  }
}

function create(html: boolean, lines = false) {
  const m = new MarkdownIt({ html, linkify: true, typographer: false })
  // `file:///C:/x` markdown-it ссылкой не считает (схема в его запретном списке) — разворачиваем в путь заранее:
  // открывает такие ссылки приложение (files/openLink.ts), окно по ним никуда не переходит
  const normalize = m.normalizeLink.bind(m)
  m.normalizeLink = (url) => normalize(fileUrlToPath(url))
  m.core.ruler.after('inline', 'efpat-task-lists', taskLists)
  m.core.ruler.after('inline', 'efpat-heading-ids', headingIds)
  if (lines) m.core.ruler.push('efpat-source-lines', sourceLines)
  return m
}
// файлы .md могут содержать разметку HTML; в ответах модели «<name>» — это текст, а не тег
const mdFiles = create(true)
const mdChat = create(false)
const mdFilesLines = create(true, true)
const mdChatLines = create(false, true)

// Разметка чужого README попадает прямо в окно приложения (F6): не даём ей рисовать поддельный интерфейс
// поверх окна — без стилей, верхнего слоя (popover, dialog), полей и кнопок, карт ссылок и классов приложения.
const SANITIZE = {
  ADD_ATTR: ['target'],
  FORBID_TAGS: ['style', 'iframe', 'object', 'embed', 'form', 'area', 'map', 'dialog', 'button', 'select', 'optgroup', 'option', 'datalist', 'textarea', 'label', 'fieldset'],
  FORBID_ATTR: ['style', 'popover', 'popovertarget', 'popovertargetaction'],
  // id и name — с приставкой user-content-, как на GitHub: разметка не подменит глобальные имена окна
  SANITIZE_NAMED_PROPS: true,
}
/** Выравнивание колонок таблиц markdown-it — единственный стиль, который остаётся. */
const TABLE_ALIGN = /^text-align:(left|right|center)$/
/** Классы, которые ставит сам markdown-it (язык блока кода) и плагин списков задач. */
const OWN_CLASS = /^(language-[\w+#.-]+|task-list-item)$/
/**
 * Ссылка на полный путь Windows (`C:/x`, `C:%5Cx`). DOMPurify принимает букву диска за неизвестную схему и срезает
 * адрес — ссылка на файл в ответе модели оставалась мёртвой. Оставляем: по щелчку её открывает приложение своей
 * проверкой (files/openLink.ts → main/openPolicy.ts), а переход окна по любому адресу запрещён в main/security.ts.
 */
const DRIVE_HREF = /^[A-Za-z]:(?:[\\/]|%5C)/i

// своя копия DOMPurify: хуки не должны задевать mermaid, у него та же библиотека
const purify = DOMPurify()
// вне окна (тесты в Node) DOMPurify не работает и хуков у него нет
if (purify.isSupported) {
  purify.addHook('uponSanitizeAttribute', (node, ev) => {
    if (ev.attrName === 'style') {
      if ((node.nodeName === 'TH' || node.nodeName === 'TD') && TABLE_ALIGN.test(ev.attrValue)) ev.forceKeepAttr = true
      else ev.keepAttr = false
    } else if (ev.attrName === 'class') {
      ev.attrValue = ev.attrValue.split(/\s+/).filter((c) => OWN_CLASS.test(c)).join(' ')
      if (!ev.attrValue) ev.keepAttr = false
    } else if (ev.attrName === 'href' && node.nodeName === 'A' && DRIVE_HREF.test(ev.attrValue)) {
      ev.forceKeepAttr = true
    }
  })
  // поле ввода остаётся только «галочкой» списка задач: выключенной и без прочих атрибутов
  purify.addHook('afterSanitizeAttributes', (node) => {
    if (node.nodeName !== 'INPUT') return
    const checked = node.hasAttribute('checked')
    for (const a of [...node.attributes]) node.removeAttribute(a.name)
    node.setAttribute('type', 'checkbox')
    node.setAttribute('disabled', '')
    if (checked) node.setAttribute('checked', '')
  })
}

/** Markdown → безопасный HTML (скрипты, обработчики событий и опасные ссылки вычищены). */
export function renderMarkdown(src: string, opts: { html?: boolean; lines?: boolean } = {}): string {
  const md = opts.html === false ? (opts.lines ? mdChatLines : mdChat) : opts.lines ? mdFilesLines : mdFiles
  return purify.sanitize(md.render(src), SANITIZE)
}

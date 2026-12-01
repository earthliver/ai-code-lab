// Точка расширения «действия над выделенным» (ядро). Редакторы, просмотр Markdown, лента чата и дифф говорят только с
// этим портом: описывают, где выделение, а что с ним делать — решает модуль «Спросить ИИ о выделенном»
// (modules/selection), который подставляет себя при загрузке. Без модуля — ничего: ни меню, ни кнопки, ни Ctrl+I.
import type { ReactNode, RefObject } from 'react'
import type { editor } from 'monaco-editor/editor'
import type { loadMonaco } from '../monaco/loader'
import type { Doc } from '../files/documents'

type Monaco = Awaited<ReturnType<typeof loadMonaco>>
type IDisposable = { dispose(): void }

/** Файл в Monaco: путь, несохранённость, версия (сторона диффа), файл с сервера Git. */
export interface MonacoSelectionSource {
  path: string
  dirty: () => boolean
  readOnly?: boolean
  /** не текущий файл, а версия из git или с сервера (подпись стороны диффа) */
  version?: string
  /** правая сторона диффа, а не редактор файла */
  kind?: 'code' | 'diff'
  /** файл с сервера Git — на диске его нет */
  server?: boolean
}

/** Где выделение в HTML-области; null — выделения нет. */
export type SelectionPlace =
  /** лента чата или транскрипта: заголовок вкладки, папка чата, поле ввода этой же вкладки */
  | { kind: 'feed'; el: HTMLElement; title: string; cwd?: string; here?: { chatId?: string; insert: (text: string) => void } }
  /** просмотр Markdown файла на диске */
  | { kind: 'preview'; el: HTMLElement; doc: Doc }
  /** просмотр Markdown текста, которого нет на диске (файл с сервера Git) */
  | { kind: 'text'; el: HTMLElement; text: string; file: { path: string; version: string; server: true } }

export interface SelectionOverlay {
  onMouseUp: () => void
  onKeyUp: (e: React.KeyboardEvent) => void
  onContextMenu: (e: React.MouseEvent) => void
  /** кнопка над выделением — положить внутрь прокручиваемой области (у неё `position: relative`) */
  button: ReactNode
}

/** Изменение строки Monaco (getLineChanges): 0 в EndLineNumber — вставка или удаление. */
export interface DiffLineChange {
  originalStartLineNumber: number
  originalEndLineNumber: number
  modifiedStartLineNumber: number
  modifiedEndLineNumber: number
}

/** Дифф на момент нажатия «Объяснить изменения». */
export interface DiffExplainRequest {
  path: string
  leftLabel: string
  rightLabel: string
  original: string
  modified: string
  changes: DiffLineChange[]
  git?: { root: string; left: string; right: string }
  /** файл с сервера Git: агенту папку не предлагать */
  server?: boolean
}

export interface SelectionPort {
  attachMonaco: (monaco: Monaco, ed: editor.IStandaloneCodeEditor, panelId: string, src: MonacoSelectionSource) => IDisposable
  /** хук: вызывается в каждом рендере, реализация на всё время окна одна (подставляется при загрузке) */
  useOverlay: (scroller: RefObject<HTMLElement | null>, place: () => SelectionPlace | null, panelId?: string) => SelectionOverlay
  /** кнопка «Объяснить изменения» видна */
  useExplainDiff: () => boolean
  /** null — дифф ещё считается */
  explainDiff: (req: DiffExplainRequest | null) => void
  /** исходник Markdown отрисованного ответа — по нему выделенные блоки уходят исходником */
  noteMarkdown: (el: Element, source: string) => void
}

const NONE: SelectionOverlay = { onMouseUp: () => {}, onKeyUp: () => {}, onContextMenu: () => {}, button: null }

let port: SelectionPort = {
  attachMonaco: () => ({ dispose: () => {} }),
  useOverlay: () => NONE,
  useExplainDiff: () => false,
  explainDiff: () => {},
  noteMarkdown: () => {},
}

/** Модуль подставляет себя при загрузке (до первой отрисовки: useOverlay — хук). */
export function setSelectionPort(p: SelectionPort): void {
  port = p
}

export const attachSelection: SelectionPort['attachMonaco'] = (...a) => port.attachMonaco(...a)
export const useSelectionOverlay: SelectionPort['useOverlay'] = (...a) => port.useOverlay(...a)
export const useExplainDiff: SelectionPort['useExplainDiff'] = () => port.useExplainDiff()
export const explainDiff: SelectionPort['explainDiff'] = (req) => port.explainDiff(req)
export const noteMarkdown: SelectionPort['noteMarkdown'] = (el, source) => port.noteMarkdown(el, source)

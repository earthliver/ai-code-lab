// Темы Monaco по стилям — чистые данные без DOM и стора (их проверяет theme/themes.test.ts под Node).
import { tokensOf, type StyleId, type ThemeKind } from '../theme/themes'

/**
 * Monaco понимает в теме только hex: строку `rgba(…)` он не разбирает и подставляет красный
 * (так ползунок прокрутки и обзор диффа становились красными). Переводим в #RRGGBBAA.
 */
export function hex(color: string): string {
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(color.trim())
  if (!m) return color
  const h = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')
  return '#' + h(+m[1]!) + h(+m[2]!) + h(+m[3]!) + (m[4] !== undefined ? h(+m[4] * 255) : '')
}

export interface EditorExtra {
  /** строка курсора, курсор, выделение — их нет среди токенов оболочки */
  line: string
  cursor: string
  selection: string
  /** подсветка синтаксиса стиля (цвет без #); без неё — стандартная vs / vs-dark */
  rules?: { token: string; foreground?: string; fontStyle?: string }[]
  /** доп. цвета редактора: текст, номера строк, направляющие отступов */
  colors?: Record<string, string>
}

/** Подсветка по ролям: ключевые слова, строки, числа, типы, комментарии, регулярные выражения, разметка. */
function syntax(c: { comment: string; keyword: string; string: string; number: string; type: string; regexp: string }, italicComments = true) {
  return [
    { token: 'comment', foreground: c.comment, fontStyle: italicComments ? 'italic' : '' },
    { token: 'keyword', foreground: c.keyword },
    { token: 'string', foreground: c.string },
    { token: 'string.key.json', foreground: c.keyword },
    { token: 'number', foreground: c.number },
    { token: 'regexp', foreground: c.regexp },
    { token: 'type', foreground: c.type },
    { token: 'tag', foreground: c.keyword },
    { token: 'attribute.name', foreground: c.type },
    { token: 'attribute.value', foreground: c.string },
    { token: 'metatag', foreground: c.regexp },
  ]
}

/** Текст, номера строк и направляющие отступов в цветах стиля. */
function gutter(fg: string, lineNumber: string, indent: string, indentActive: string): Record<string, string> {
  return {
    'editor.foreground': fg,
    'editorLineNumber.foreground': lineNumber,
    'editorLineNumber.activeForeground': fg,
    'editorIndentGuide.background1': indent,
    'editorIndentGuide.activeBackground1': indentActive,
  }
}

export const EDITOR_EXTRA: Record<StyleId, Record<ThemeKind, EditorExtra>> = {
  modern: {
    dark: { line: '#282828', cursor: '#aeafad', selection: '#264f78' },
    light: { line: '#eeeeee', cursor: '#000000', selection: '#add6ff' },
  },
  dossier: {
    dark: { line: '#22252a', cursor: '#a5aaf6', selection: '#363b6e' },
    light: { line: '#eceef2', cursor: '#3a40a0', selection: '#d3d6f3' },
  },
  // чернила на миллиметровке; в цианотипии — цветные карандаши на сини. Комментарии — рукописным курсивом
  journal: {
    light: {
      line: '#e3e9ee',
      cursor: '#1f4e9a',
      selection: '#cfdcf0',
      rules: syntax({ comment: '6b7480', keyword: '1f4e9a', string: '8a5a2b', number: 'b4475a', type: '22706f', regexp: '9a3b78' }),
      colors: gutter('#1b2a4a', '#7a8593', '#e3e9ee', '#b9c4cf'),
    },
    dark: {
      line: '#1b3a5a',
      cursor: '#f4d27a',
      selection: '#2c5582',
      rules: syntax({ comment: '8da4ba', keyword: 'f4d27a', string: 'a8e6cf', number: 'f7a8b0', type: '8fd3f4', regexp: 'd9b8ff' }),
      colors: gutter('#e6eef6', '#6f8aa5', '#1f4466', '#3c6288'),
    },
  },
  // оправа, шерсть, рожки: ключевые слова — зеленью, строки — цветом рожек, типы — стеклом
  flask: {
    light: {
      line: '#e5efe7',
      cursor: '#117046',
      selection: '#c5e8cd',
      rules: syntax({ comment: '58756a', keyword: '117046', string: '8a5a32', number: '9b3a63', type: '1f6fb2', regexp: '9b3a63' }),
      colors: gutter('#0e2926', '#6f8a7e', '#dde9e0', '#9fbfa8'),
    },
    dark: {
      line: '#1f433a',
      cursor: '#68d264',
      selection: '#2f5e50',
      rules: syntax({ comment: '8fae9f', keyword: '7fdc7b', string: 'e8c48f', number: 'f4a3c0', type: '8cc8ff', regexp: 'f4a3c0' }),
      colors: gutter('#f1eee3', '#6f9485', '#24493f', '#3f6d5f'),
    },
  },
  // цвета приборов: синий, зелёная и янтарная лампы, оранжевый; без курсива — гравировка, а не почерк
  console: {
    light: {
      line: '#e4e7e2',
      cursor: '#ea7424',
      selection: '#f6d3b8',
      rules: syntax({ comment: '5f676a', keyword: '1d5fa8', string: '1f7a3a', number: 'b4510f', type: '8a5300', regexp: 'a33a2b' }, false),
      colors: gutter('#2b2622', '#7d8681', '#dde1db', '#a9b0ab'),
    },
    dark: {
      line: '#2d353b',
      cursor: '#ff7a2f',
      selection: '#3f4b55',
      rules: syntax({ comment: '8e9aa2', keyword: '5cc8e6', string: '7ed49a', number: 'ff9152', type: 'f5c66b', regexp: 'ff8a7a' }, false),
      colors: gutter('#dce2e6', '#72808a', '#323b41', '#4f5b63'),
    },
  },
}

/**
 * Правила подсветки темы Monaco. Первым — цвет текста по умолчанию ({ token: '' }), явно у каждой темы:
 * Monaco (standaloneThemeService, getter tokenTheme) дописывает `editor.foreground` темы прямо в общий массив
 * правил встроенной vs / vs-dark, и без своего правила тема наследовала цвет текста последнего определённого
 * стиля (у Modern тёмной текст становился цветом «Пульта»). У Modern и «Досье» — исходные цвета vs / vs-dark.
 */
export function editorRules(style: StyleId, kind: ThemeKind): { token: string; foreground?: string; fontStyle?: string }[] {
  const x = EDITOR_EXTRA[style][kind]
  const fg = x.colors?.['editor.foreground']?.replace('#', '') ?? (kind === 'dark' ? 'd4d4d4' : '000000')
  return [{ token: '', foreground: fg }, ...(x.rules ?? [])]
}

/** Цвета темы Monaco для стиля: токены оболочки + EDITOR_EXTRA, уже в hex. */
export function editorColors(style: StyleId, kind: ThemeKind): Record<string, string> {
  const t = tokensOf(style, kind)
  const x = EDITOR_EXTRA[style][kind]
  const colors: Record<string, string> = {
    'editor.background': t.bg,
    'editorGutter.background': t.bg,
    'minimap.background': t.bg,
    'editor.lineHighlightBorder': x.line,
    'editorWidget.background': t.widgetBg,
    'editorWidget.border': t.widgetBorder,
    'input.background': t.inputBg,
    'focusBorder': t.accent,
    'editorCursor.foreground': x.cursor,
    'editor.selectionBackground': x.selection,
    'scrollbarSlider.background': t.scrollbar,
    'scrollbarSlider.hoverBackground': t.scrollbarHover,
    ...x.colors,
  }
  return Object.fromEntries(Object.entries(colors).map(([k, v]) => [k, hex(v)]))
}

import { DEFAULT_SETTINGS } from '@efpat/shared'
import { useApp } from '../state/app'
import { STYLES, themeId, type StyleId } from '../theme/themes'
import { editorColors, editorRules } from './editorThemes'

type MonacoNs = typeof import('monaco-editor/editor')

let promise: Promise<MonacoNs> | null = null

/** Monaco грузится лениво, при первом открытии файла: стартовый бандл окна остаётся лёгким. */
export function loadMonaco(): Promise<MonacoNs> {
  if (!promise) {
    promise = import('./setup').then((m) => {
      defineThemes(m.monaco)
      // глобальная тема: по ней colorize красит блоки кода в чате и markdown, даже когда редактор не открыт
      m.monaco.editor.setTheme(monacoThemeName(useApp.getState().themeId))
      useApp.subscribe((s, prev) => {
        if (s.themeId !== prev.themeId) m.monaco.editor.setTheme(monacoThemeName(s.themeId))
      })
      return m.monaco
    })
  }
  return promise
}

/** Темы всех стилей: цвета — editorThemes.ts (там же перевод rgba → hex), подсветка синтаксиса — по стилю. */
function defineThemes(monaco: MonacoNs): void {
  for (const style of Object.keys(STYLES) as StyleId[]) {
    for (const kind of ['dark', 'light'] as const) {
      monaco.editor.defineTheme(monacoThemeName(themeId(style, kind)), {
        base: kind === 'dark' ? 'vs-dark' : 'vs',
        inherit: true,
        rules: editorRules(style, kind),
        colors: editorColors(style, kind),
      })
    }
  }
}

/** Имя темы Monaco по themeId из состояния окна (стиль + светлая/тёмная). */
export function monacoThemeName(id: string): string {
  return `efpat-${id}`
}

/**
 * Шрифт редактора: свой из настроек — как задан; значение по умолчанию означает «моноширинный шрифт стиля»
 * (--font-mono текущего стиля), чтобы в редакторе был тот же шрифт, что в блоках кода и выводе инструментов.
 */
export function editorFontFamily(fontFamily: string | undefined): string | undefined {
  if (fontFamily && fontFamily !== DEFAULT_SETTINGS.editor.fontFamily) return fontFamily
  const css = getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim()
  return css || fontFamily
}

/**
 * Шрифт стиля лежит в сборке и грузится при первом использовании: Monaco меряет буквы сразу, и пока шрифт
 * не пришёл, курсор встаёт мимо. Дожидаемся загрузки и просим пересчитать метрики.
 */
export function ensureEditorFont(monaco: MonacoNs, family: string | undefined): void {
  const first = family?.split(',')[0]?.trim()
  if (!first) return
  void document.fonts
    .load(`14px ${first}`)
    .then((faces) => {
      if (faces.length) monaco.editor.remeasureFonts()
    })
    .catch(() => undefined)
}

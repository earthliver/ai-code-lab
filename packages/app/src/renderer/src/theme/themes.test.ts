// Палитры стилей: контраст по WCAG 2.2 и формат цветов, которые уходят в Monaco и в кнопки окна.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { STYLES, tokensOf, type StyleId, type ThemeKind, type ThemeTokens } from './themes'
import { EDITOR_EXTRA, editorColors, editorRules } from '../monaco/editorThemes'

type Rgba = { r: number; g: number; b: number; a: number }

function parse(color: string): Rgba {
  const c = color.trim()
  let m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(c)
  if (m) {
    const n = parseInt(m[1]!, 16)
    return { r: n >> 16, g: (n >> 8) & 255, b: n & 255, a: m[2] ? parseInt(m[2], 16) / 255 : 1 }
  }
  m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(c)
  if (m) return { r: +m[1]!, g: +m[2]!, b: +m[3]!, a: m[4] === undefined ? 1 : +m[4] }
  throw new Error(`не цвет: ${color}`)
}

/** Полупрозрачный цвет поверх непрозрачного фона. */
function over(fg: Rgba, bg: Rgba): Rgba {
  const mix = (x: number, y: number) => x * fg.a + y * (1 - fg.a)
  return { r: mix(fg.r, bg.r), g: mix(fg.g, bg.g), b: mix(fg.b, bg.b), a: 1 }
}

function luminance({ r, g, b }: Rgba): number {
  const lin = (v: number) => {
    const s = v / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

function contrast(fg: string, bg: string, base?: string): number {
  const b = base ? over(parse(bg), parse(base)) : parse(bg)
  const f = over(parse(fg), b)
  const [hi, lo] = [luminance(f), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (hi + 0.05) / (lo + 0.05)
}

type K = keyof ThemeTokens
/** [текст, фон, подложка полупрозрачного фона] — нужен контраст 4,5 */
const TEXT: [K, K, K?][] = [
  ['fg', 'bg'],
  ['fgMuted', 'bg'],
  ['fgMuted', 'sidebarBg'],
  ['sidebarFg', 'sidebarBg'],
  ['titlebarFg', 'titlebarBg'],
  ['statusbarFg', 'statusbarBg'],
  ['tabActiveFg', 'tabActiveBg'],
  ['tabInactiveFg', 'tabInactiveBg'],
  ['listActiveFg', 'listActive', 'sidebarBg'],
  ['inputFg', 'inputBg'],
  ['inputPlaceholder', 'inputBg'],
  ['accentFg', 'accent'],
  ['button2Fg', 'button2Bg'],
  ['link', 'bg'],
  ['menuFg', 'menuBg'],
  ['badgeFg', 'badgeBg'],
  ['fg', 'codeBg'],
  ['error', 'bg'],
  ['warning', 'bg'],
  ['success', 'bg'],
  ['info', 'bg'],
]
/** значки, рамки полей, индикаторы и кольцо фокуса — нужен контраст 3 */
const UI: [K, K][] = [
  ['activityFg', 'activityBg'],
  ['activityFgInactive', 'activityBg'],
  ['inputBorder', 'inputBg'],
  ['accent', 'bg'],
]

/**
 * Известные недоборы. Modern и «Досье» подтянуты до порогов по решению пользователя 15.10.2026 (находки
 * docs/design/DESIGN-REVIEW.md). У «Пульта» сигнальный оранжевый — заливка под тёмный текст; линии,
 * индикаторы и фокус на светлом фоне он рисует тёмно-оранжевым (styles/console.css).
 */
const KNOWN = new Set<string>(['console-light: accent/bg'])

const pairs = (Object.keys(STYLES) as StyleId[]).flatMap((style) => (['light', 'dark'] as ThemeKind[]).map((kind) => ({ style, kind })))

test('палитры: текст ≥ 4,5, значки и индикаторы ≥ 3', () => {
  const low: string[] = []
  for (const { style, kind } of pairs) {
    const t = tokensOf(style, kind)
    for (const [fg, bg, base] of TEXT) {
      const r = contrast(t[fg], t[bg], base && t[base])
      const key = `${style}-${kind}: ${fg}/${bg}`
      if (r < 4.5 && !KNOWN.has(key)) low.push(`${key} = ${r.toFixed(2)}`)
    }
    for (const [fg, bg] of UI) {
      const r = contrast(t[fg], t[bg])
      const key = `${style}-${kind}: ${fg}/${bg}`
      if (r < 3 && !KNOWN.has(key)) low.push(`${key} = ${r.toFixed(2)}`)
    }
  }
  assert.deepEqual(low, [])
})

test('подсветка синтаксиса стилей: токены ≥ 4,5 к фону редактора, номера строк ≥ 3', () => {
  const low: string[] = []
  for (const { style, kind } of pairs) {
    const x = EDITOR_EXTRA[style][kind]
    const bg = tokensOf(style, kind).bg
    for (const rule of x.rules ?? []) {
      if (!rule.foreground) continue
      const r = contrast('#' + rule.foreground, bg)
      if (r < 4.5) low.push(`${style}-${kind}: ${rule.token} = ${r.toFixed(2)}`)
    }
    const ln = x.colors?.['editorLineNumber.foreground']
    if (ln && contrast(ln, bg) < 3) low.push(`${style}-${kind}: номера строк = ${contrast(ln, bg).toFixed(2)}`)
  }
  assert.deepEqual(low, [])
})

test('каждая тема Monaco задаёт свой цвет текста первым правилом (Monaco делит правила vs / vs-dark между темами)', () => {
  for (const { style, kind } of pairs) {
    const [first] = editorRules(style, kind)
    assert.equal(first?.token, '', `${style}-${kind}`)
    assert.match(first?.foreground ?? '', /^[0-9a-f]{6}$/i, `${style}-${kind}`)
  }
  // Modern и «Досье» — исходные цвета текста vs / vs-dark, как до стилей с подсветкой
  assert.equal(editorRules('modern', 'dark')[0]?.foreground, 'd4d4d4')
  assert.equal(editorRules('dossier', 'light')[0]?.foreground, '000000')
})

test('цвета для Monaco — только hex, для кнопок окна — #RRGGBB', () => {
  for (const { style, kind } of pairs) {
    for (const [k, v] of Object.entries(editorColors(style, kind))) {
      assert.match(v, /^#[0-9a-f]{6}([0-9a-f]{2})?$/i, `${style}-${kind}: ${k} = ${v}`)
    }
    const t = tokensOf(style, kind)
    assert.match(t.titlebarBg, /^#[0-9a-f]{6}$/i, `${style}-${kind}: titlebarBg`)
    assert.match(t.titlebarFg, /^#[0-9a-f]{6}$/i, `${style}-${kind}: titlebarFg`)
    for (const [k, v] of Object.entries(t)) assert.doesNotThrow(() => parse(v), `${style}-${kind}: ${k} = ${v}`)
  }
})

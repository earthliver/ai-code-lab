import { test } from 'node:test'
import assert from 'node:assert/strict'
import { luminance, toRgb } from '../markdown/diagramColors'
import { STYLES, tokensOf, type StyleId, type ThemeKind } from '../theme/themes'
import { modelFamily } from './modelFamily'
import { PROVIDER_GLYPHS } from './providerGlyphs'
import { readableOn, tabGlyph, type TabIconStyle } from './tabIcon'

const glyph = (style: TabIconStyle, model: string | undefined, provider?: Parameters<typeof modelFamily>[1]) => tabGlyph(style, modelFamily(model, provider)!)

test('значок вкладки: знак провайдера по семейству модели', () => {
  for (const m of ['claude-opus-5-5', 'opus[1m]', 'sonnet', 'claude-haiku-5-5', 'claude-fable-5-1']) assert.equal(glyph('brand', m)?.id, 'claude', m)
  // модель ещё не известна — по провайдеру
  assert.equal(glyph('brand', undefined, 'claude-subscription')?.id, 'claude')
  assert.equal(glyph('brand', 'gpt-5.2', 'openai-api')?.id, 'openai')
  assert.equal(glyph('brand', 'grok-4.7', 'grok-subscription')?.id, 'grok')
  assert.equal(glyph('brand', 'kimi-k2', 'kimi-code')?.id, 'kimi')
  // знак Claude — в фирменном цвете, одноцветные знаки — цветом текста
  assert.equal(glyph('brand', 'opus')?.color, '#D97757')
  assert.equal(glyph('brand', 'gpt-5.2')?.color, null)
})

test('значок вкладки: знак инструмента — Claude Code и Codex, у остальных знак провайдера', () => {
  assert.equal(glyph('tool', 'claude-sonnet-5-5')?.id, 'claudecode')
  assert.equal(glyph('tool', 'gpt-5.2', 'openai-api')?.id, 'codex')
  assert.equal(glyph('tool', 'grok-4.7')?.id, 'grok')
  assert.equal(glyph('tool', 'kimi-k2')?.id, 'kimi')
})

test('значок вкладки: «одним цветом» — тот же знак без фирменного цвета', () => {
  assert.equal(glyph('mono', 'opus')?.id, 'claude')
  assert.equal(glyph('mono', 'opus')?.color, null)
  assert.equal(glyph('mono', 'kimi-k2')?.color, null)
})

test('значок вкладки: буква остаётся в виде «буква» и у локальной модели', () => {
  assert.equal(glyph('letter', 'opus'), null)
  assert.equal(glyph('plain', 'opus'), null)
  // у локальной модели знака нет ни в одном виде
  for (const style of ['brand', 'mono', 'tool'] as const) assert.equal(glyph(style, 'llama3.1:8b', 'local-openai'), null, style)
})

test('знаки: в данных только геометрия, цвет — шестнадцатеричный или его нет', () => {
  for (const [id, g] of Object.entries(PROVIDER_GLYPHS)) {
    assert.ok(g.paths.length > 0, id)
    for (const d of g.paths) assert.match(d, /^[MmLlHhVvCcSsQqTtAaZz0-9eE+\-., ]+$/, id)
    if (g.color !== null) assert.match(g.color, /^#[0-9A-F]{6}$/i, id)
    assert.match(g.label, /^[A-Za-z ]+$/, id)
  }
})

const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(toRgb(a)), luminance(toRgb(b))]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

test('фирменный цвет знака различим на вкладках всех стилей, светлых и тёмных', () => {
  const colors = Object.values(PROVIDER_GLYPHS).flatMap((g) => (g.color ? [g.color] : []))
  assert.ok(colors.length >= 2)
  for (const style of Object.keys(STYLES) as StyleId[])
    for (const kind of ['light', 'dark'] as ThemeKind[]) {
      const tk = tokensOf(style, kind)
      const grounds = [tk.tabActiveBg, tk.tabInactiveBg]
      for (const color of colors) {
        const shown = readableOn(color, grounds, tk.tabActiveFg)
        for (const bg of grounds) assert.ok(contrast(shown, bg) >= 3, `${style} ${kind}: ${color} → ${shown} на ${bg} = ${contrast(shown, bg).toFixed(2)}`)
      }
    }
})

test('фирменный цвет не меняется там, где он и так различим', () => {
  const dark = tokensOf('modern', 'dark')
  assert.equal(readableOn('#D97757', [dark.tabActiveBg, dark.tabInactiveBg], dark.tabActiveFg), '#D97757')
  // на серой неактивной вкладке светлого «Пульта» — темнее, но не цвет текста: знак остаётся рыжим
  const light = tokensOf('console', 'light')
  const shown = readableOn('#D97757', [light.tabActiveBg, light.tabInactiveBg], light.tabActiveFg)
  assert.notEqual(shown, '#D97757')
  assert.notEqual(shown.toLowerCase(), light.tabActiveFg.toLowerCase())
  const [r, g, b] = toRgb(shown)
  assert.ok(r > g && g > b, `остался тёплым: ${shown}`)
  // цвет не в виде #rrggbb не трогаем
  assert.equal(readableOn('rgb(1, 2, 3)', ['#ffffff'], '#000000'), 'rgb(1, 2, 3)')
  assert.equal(readableOn('#D97757', ['var(--c-bg)'], '#000000'), '#D97757')
})

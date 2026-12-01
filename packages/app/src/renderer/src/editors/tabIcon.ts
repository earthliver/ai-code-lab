// Какой знак рисовать на вкладке чата и транскрипта (Настройки → «Оформление» → «Значок вкладки чата»).
// Чистые функции: семейство модели → знак набора, фирменный цвет → цвет, различимый на вкладке. Сам значок рисует
// ModelIcon.tsx.
import type { AppSettings } from '@efpat/shared'
import { luminance, toHex, toRgb, type Rgb } from '../markdown/diagramColors'
import type { ModelFamily } from './modelFamily'
import { PROVIDER_GLYPHS, type GlyphId } from './providerGlyphs'

export type TabIconStyle = AppSettings['ui']['tabIcon']

type Vendor = 'claude' | 'openai' | 'grok' | 'kimi'

/** Чей знак у семейства модели (ключ — класс семейства из modelFamily.ts). У локальной модели знака нет: остаётся буква. */
const VENDOR: Record<string, Vendor> = {
  'm-opus': 'claude',
  'm-sonnet': 'claude',
  'm-haiku': 'claude',
  'm-fable': 'claude',
  'm-claude': 'claude',
  'm-gpt': 'openai',
  'm-grok': 'grok',
  'm-kimi': 'kimi',
}

/** знак провайдера; знак Claude — тот же, что на вкладке расширения Claude Code в VS Code */
const BRAND: Record<Vendor, GlyphId> = { claude: 'claude', openai: 'openai', grok: 'grok', kimi: 'kimi' }
/** знак инструмента: Claude Code и Codex; у остальных своего нет — знак провайдера */
const TOOL: Record<Vendor, GlyphId> = { ...BRAND, claude: 'claudecode', openai: 'codex' }

export interface TabGlyph {
  id: GlyphId
  paths: readonly string[]
  /** цвет заливки; null — цвет текста вкладки */
  color: string | null
}

/**
 * Знак вместо буквы; null — рисовать букву семейства (стиль «буква», локальная модель, семейство без знака).
 * Стиль `plain` сюда не доходит: ModelIcon рисует обычный значок вкладки.
 */
export function tabGlyph(style: TabIconStyle, family: ModelFamily): TabGlyph | null {
  if (style === 'letter' || style === 'plain') return null
  const vendor = VENDOR[family.key]
  if (!vendor) return null
  const id = (style === 'tool' ? TOOL : BRAND)[vendor]
  const g = PROVIDER_GLYPHS[id]
  return { id, paths: g.paths, color: style === 'mono' ? null : g.color }
}

const HEX = /^#[0-9a-f]{6}$/i
const contrast = (a: number, b: number): number => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)

/**
 * Фирменный цвет знака, различимый на всех данных фонах (контраст не ниже `min` — как у значков в проверке тем).
 * Различим и так — возвращается как есть: на тёмных вкладках знак Claude ровно того цвета, что в расширении VS Code.
 * Иначе цвет понемногу смешивается с цветом текста, пока не станет различим: на светлых вкладках знак чуть темнее,
 * на серых неактивных вкладках «Пульта» — заметно. Цвета не в виде `#rrggbb` не трогаем.
 */
export function readableOn(color: string, backgrounds: readonly string[], ink: string, min = 3): string {
  if (![color, ink, ...backgrounds].every((c) => HEX.test(c))) return color
  const from = toRgb(color)
  const to = toRgb(ink)
  const grounds = backgrounds.map((bg) => luminance(toRgb(bg)))
  const STEPS = 20
  for (let k = 0; k <= STEPS; k++) {
    const mixed = from.map((v, i) => v + ((to[i]! - v) * k) / STEPS) as Rgb
    const l = luminance(mixed)
    if (grounds.every((bg) => contrast(l, bg) >= min)) return k ? toHex(mixed) : color
  }
  return ink
}

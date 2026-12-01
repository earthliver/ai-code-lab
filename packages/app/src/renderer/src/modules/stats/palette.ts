// Цвета графиков статистики. Категориальная палитра — проверенная (dataviz validate_palette: яркость, насыщенность,
// различимость при дальтонизме, контраст) на поверхностях всех стилей; значения — в stats.css (--c-series-N, светлая и
// тёмная тема). Цвет закреплён за сущностью, а не за местом в рейтинге: отбор не перекрашивает оставшиеся серии.
import { modelFamily } from '../../editors/modelFamily'

export const series = (slot: number) => `var(--c-series-${slot})`
export const OTHER = 'var(--c-series-other)'

/** Семейства моделей — постоянные места палитры (как буквы на значках вкладок). */
const FAMILY_SLOT: Record<string, number> = { Opus: 1, Sonnet: 2, Haiku: 3, Fable: 7, GPT: 6, Grok: 5, Claude: 8 }

export function familyOf(model: string): string {
  if (!model) return ''
  const f = modelFamily(model)
  if (!f) return /gpt|codex|^o\d/i.test(model) ? 'GPT' : 'Local'
  return f.key === 'm-local' ? 'Local' : f.label
}

/** Подпись семейства: у моделей Anthropic — с «Claude» (Opus → Claude Opus), иначе как есть. */
export function familyLabel(family: string): string {
  return /^(Opus|Sonnet|Haiku|Fable)$/.test(family) ? `Claude ${family}` : family
}

export function familyColor(family: string): string {
  if (family === 'Local') return series(4)
  const slot = FAMILY_SLOT[family]
  return slot ? series(slot) : OTHER
}

/** Источники — свои места; Claude Code из разных мест и чаты приложения. */
const SOURCE_SLOT: Record<string, number> = { sdk: 1, vscode: 2, cli: 3, 'anthropic-api': 7, 'codex-chatgpt': 6, 'grok-subscription': 5, 'local-openai': 4 }

export function sourceColor(source: string): string {
  const slot = SOURCE_SLOT[source]
  return slot ? series(slot) : OTHER
}

/** Виды токенов. */
export const TOKEN_KINDS = ['input', 'output', 'cacheRead', 'cacheWrite'] as const
export type TokenKind = (typeof TOKEN_KINDS)[number]
export const TOKEN_COLOR: Record<TokenKind, string> = { input: series(1), output: series(2), cacheRead: series(3), cacheWrite: series(7) }

/** Последовательная шкала карты активности: 5 ступеней одного синего (больше — темнее в светлой, светлее в тёмной). */
export const heatStep = (i: number) => `var(--c-heat-${i})`

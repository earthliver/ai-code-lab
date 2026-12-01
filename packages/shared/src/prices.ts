// Прейскурант моделей по ключам API, USD за миллион токенов — один на движок (стоимость хода чата), «Агентов» и
// статистику («сколько стоило бы по API»). Запись в кеш — тариф 5 минут. Неизвестная модель — null: оценки нет
// (движок для счёта по ключу берёт верхнюю планку сам — лучше переоценить, чем недооценить).

export interface TokenPrice {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export interface TokenUsage {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

type Card = TokenPrice & { long?: { above: number } & TokenPrice }

/** Anthropic: точные id и семейства (самый длинный подходящий префикс). */
const ANTHROPIC: Record<string, Card> = {
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-opus-5': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  'claude-sonnet-5': { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  // long — второй тариф для длинного промпта (свыше 100 тыс. токенов на входе вместе с кешем)
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125, long: { above: 100_000, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 } },
  'claude-fable-5-1': { input: 10, output: 50, cacheRead: 0.25, cacheWrite: 12.5 },
  'claude-fable-5': { input: 10, output: 50, cacheRead: 0.25, cacheWrite: 12.5 },
  // прежние поколения — их тарифы (сессии из истории)
  'claude-opus-4-1': { input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75 },
  'claude-opus-4': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  'claude-sonnet-4': { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  'claude-haiku-4': { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
}

/** OpenAI: вход, выход; чтение кеша — со скидкой семейства. */
const OPENAI: Array<[RegExp, number, number, number]> = [
  [/^gpt-5(\.\d+)?-nano/, 0.05, 0.4, 0.1],
  [/^gpt-5(\.\d+)?-mini/, 0.25, 2, 0.1],
  [/^gpt-5/, 1.25, 10, 0.1],
  [/^gpt-4\.1-nano/, 0.1, 0.4, 0.25],
  [/^gpt-4\.1-mini/, 0.4, 1.6, 0.25],
  [/^gpt-4\.1/, 2, 8, 0.25],
  [/^gpt-4o-mini/, 0.15, 0.6, 0.5],
  [/^gpt-4o/, 2.5, 10, 0.5],
  [/^o4-mini/, 1.1, 4.4, 0.25],
  [/^o3-mini/, 1.1, 4.4, 0.5],
  [/^o3/, 2, 8, 0.25],
]

function anthropicCard(model: string): Card | null {
  if (ANTHROPIC[model]) return ANTHROPIC[model]!
  let best: string | null = null
  for (const k of Object.keys(ANTHROPIC)) if (model.startsWith(k) && (!best || k.length > best.length)) best = k
  return best ? ANTHROPIC[best]! : null
}

/** Цена модели за миллион токенов; null — модели нет в прейскуранте (Codex, Grok, локальные, неизвестные). */
export function priceOf(model: string | null | undefined, usage?: TokenUsage): TokenPrice | null {
  if (!model) return null
  const card = anthropicCard(model)
  if (card) return card.long && usage && usage.input + usage.cacheRead + usage.cacheWrite > card.long.above ? card.long : card
  const o = OPENAI.find(([re]) => re.test(model))
  return o ? { input: o[1], output: o[2], cacheRead: o[1] * o[3], cacheWrite: o[1] } : null
}

/** Стоимость по тарифам API, $ (6 знаков); null — оценки нет. */
export function costOf(model: string | null | undefined, u: TokenUsage): number | null {
  const p = priceOf(model, u)
  if (!p) return null
  return Math.round(((u.input * p.input + u.output * p.output + u.cacheRead * p.cacheRead + u.cacheWrite * p.cacheWrite) / 1_000_000) * 1e6) / 1e6
}

/** Модель OpenAI в прейскуранте (иначе «Агенты» берут верхнюю планку). */
export function openAiPrice(model: string): { input: number; output: number; known: boolean } {
  const o = OPENAI.find(([re]) => re.test(model))
  return o ? { input: o[1], output: o[2], known: true } : { input: 15, output: 60, known: false }
}

/** Верхняя планка для счёта по ключу Anthropic, когда модели нет в прейскуранте. */
export const ANTHROPIC_FALLBACK: TokenPrice = { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 }

import type { LimitsSnapshot } from '@efpat/shared/agent'

/** Что известно о чате и расходе в момент отправки сообщения. */
export interface BudgetInput {
  chatId: string
  /** чат на подписке основного входа Claude Code: лимиты 5ч/7д в строке состояния — его */
  subscription: boolean
  /** чат по ключу API (списывается с ключа): стоимость с открытия вкладки, $; у остальных — undefined */
  apiCost?: number
  limits: LimitsSnapshot | null
  /** порог лимита подписки, %; 0 — не спрашивать */
  limitPercent: number
  /** порог стоимости чата по ключу, $; 0 — не спрашивать */
  costUsd: number
  now: number
  /** уже подтверждённое в этом запуске (ключи BudgetAsk.key) */
  confirmed: ReadonlySet<string>
}

/** keys — что подтверждает одно «Отправить»: у лимита — все окна выше порога сразу (иначе следом спросит про второе). */
export type BudgetAsk =
  | { kind: 'limit'; key: string; keys: string[]; window: '5h' | '7d'; percent: number; resetsAt?: number }
  | { kind: 'cost'; key: string; keys: string[]; cost: number; threshold: number }

/**
 * Надо ли спросить перед отправкой. Лимит: окно 5ч или 7д заполнено не меньше порога — один вопрос на окно (ключ —
 * окно и время его сброса: после сброса окно новое). Окно, чьё время сброса уже прошло, не считается — данные о нём
 * устарели. Стоимость: чат по ключу дорос до порога — вопрос на каждой следующей ступени ($10, $20, … при пороге $10).
 */
export function budgetAsk(i: BudgetInput): BudgetAsk | null {
  if (i.subscription && i.limitPercent > 0 && i.limits) {
    const windows = [
      ['5h', i.limits.fiveHour],
      ['7d', i.limits.sevenDay],
    ] as const
    let worst: Extract<BudgetAsk, { kind: 'limit' }> | null = null
    const keys: string[] = []
    for (const [name, w] of windows) {
      if (!w || (w.resetsAt !== undefined && w.resetsAt <= i.now)) continue
      const percent = Math.round(w.utilization * 100)
      if (percent < i.limitPercent) continue
      const key = `limit:${name}:${w.resetsAt ?? 'none'}`
      if (i.confirmed.has(key)) continue
      keys.push(key)
      if (!worst || percent > worst.percent) worst = { kind: 'limit', key, keys, window: name, percent, resetsAt: w.resetsAt }
    }
    if (worst) return worst
  }
  if (i.apiCost !== undefined && i.costUsd > 0 && i.apiCost >= i.costUsd) {
    const step = Math.floor(i.apiCost / i.costUsd)
    const key = `cost:${i.chatId}:${step}`
    if (!i.confirmed.has(key)) return { kind: 'cost', key, keys: [key], cost: i.apiCost, threshold: step * i.costUsd }
  }
  return null
}

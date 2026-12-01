import type { ProviderKind } from '@efpat/shared/agent'
import { addSpend, parseSpendLog, spendKind, type SpendLog } from './spendRule'

/**
 * Расход в чатах приложения по дням: стоимость каждого живого хода (по тарифам API) копится в localStorage окна —
 * по подписке это оценка, по ключам — факт. Сессии из терминала и VS Code сюда не попадают.
 */
const KEY = 'efpat.spend.v1'

/** Журнал расхода по дням (его показывает модуль «Строка лимитов» и статистика). */
export function loadSpend(): SpendLog {
  try {
    return parseSpendLog(localStorage.getItem(KEY))
  } catch {
    return {}
  }
}

const listeners = new Set<(log: SpendLog) => void>()

/** Подписка на новый расход (ход закончился); возвращает отписку. */
export function onSpend(cb: (log: SpendLog) => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

/** Ход закончился в живом чате — прибавить его стоимость к сегодняшнему дню. */
export function recordSpend(provider: ProviderKind | undefined, costUsd: number | undefined): void {
  const kind = provider ? spendKind(provider) : null
  if (!kind || !costUsd) return
  const log = addSpend(loadSpend(), Date.now(), kind, costUsd)
  try {
    localStorage.setItem(KEY, JSON.stringify(log))
  } catch {
    // хранилище окна недоступно — расход просто не копится
  }
  for (const l of listeners) l(log)
}

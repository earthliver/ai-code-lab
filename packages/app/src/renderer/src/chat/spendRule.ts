import type { ProviderKind } from '@efpat/shared/agent'

/** sub — подписка (по тарифам API, это оценка: не списывается), api — ключ API (списывается с ключа). */
export type SpendKind = 'sub' | 'api'

export interface SpendDay {
  sub: number
  api: number
}

/** Расход по дням: ключ — местная дата «ГГГГ-ММ-ДД». */
export type SpendLog = Record<string, SpendDay>

const pad = (n: number) => String(n).padStart(2, '0')

export function dayKey(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** Куда считать ход: локальные модели бесплатны — никуда. */
export function spendKind(provider: ProviderKind): SpendKind | null {
  if (provider === 'anthropic-api' || provider === 'openai-api') return 'api'
  if (provider === 'claude-subscription' || provider === 'codex-chatgpt' || provider === 'grok-subscription' || provider === 'kimi-code') return 'sub'
  return null
}

/** Новый журнал с прибавкой за день ts; дни старше keepDays выбрасываются. Отрицательное и NaN не считаются. */
export function addSpend(log: SpendLog, ts: number, kind: SpendKind, usd: number, keepDays = 60): SpendLog {
  if (!Number.isFinite(usd) || usd <= 0) return log
  const key = dayKey(ts)
  const day = log[key] ?? { sub: 0, api: 0 }
  const out: SpendLog = { ...log, [key]: { ...day, [kind]: day[kind] + usd } }
  const oldest = dayKey(ts - keepDays * 86_400_000)
  for (const k of Object.keys(out)) if (k < oldest) delete out[k]
  return out
}

/** Последние n дней, начиная с сегодняшнего (дни без расхода — нулями). */
export function lastDays(log: SpendLog, now: number, n: number): ({ day: string } & SpendDay)[] {
  const out: ({ day: string } & SpendDay)[] = []
  for (let i = 0; i < n; i++) {
    const d = new Date(now)
    d.setDate(d.getDate() - i)
    const key = dayKey(d.getTime())
    out.push({ day: key, sub: log[key]?.sub ?? 0, api: log[key]?.api ?? 0 })
  }
  return out
}

/** Журнал из хранилища: всё, что не похоже на журнал, отбрасывается. */
export function parseSpendLog(raw: string | null): SpendLog {
  try {
    const v = JSON.parse(raw ?? '{}') as unknown
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
    const out: SpendLog = {}
    for (const [k, d] of Object.entries(v as Record<string, unknown>)) {
      const x = d as Partial<SpendDay> | null
      if (/^\d{4}-\d{2}-\d{2}$/.test(k) && x && typeof x === 'object') out[k] = { sub: Number(x.sub) || 0, api: Number(x.api) || 0 }
    }
    return out
  } catch {
    return {}
  }
}

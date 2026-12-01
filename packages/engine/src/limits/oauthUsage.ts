import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { LimitsSnapshot } from '@efpat/shared/agent'

/**
 * Лимиты подписки 5ч / 7д из /api/oauth/usage (как в расширении Claude Status).
 * Токен читается из .credentials.json только на чтение и никуда не пишется, не обновляется
 * и не логируется: обновляет его сам Claude Code. utilization здесь в процентах → в долю.
 */
const URL = 'https://api.anthropic.com/api/oauth/usage'
const CACHE_MS = 60_000
const BACKOFF_429_MS = 5 * 60_000

function parseReset(v: unknown): number | undefined {
  if (v == null || v === '') return undefined
  if (typeof v === 'number') return v > 1e12 ? v : v * 1000
  const t = Date.parse(String(v))
  return Number.isFinite(t) ? t : undefined
}

function pct(v: unknown): number | undefined {
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? Math.min(100, n) / 100 : undefined
}

export function parseUsage(body: Record<string, any>): LimitsSnapshot {
  const win = (w: Record<string, unknown> | undefined) => {
    const u = pct(w?.utilization ?? w?.used_percentage)
    return u === undefined ? undefined : { utilization: u, resetsAt: parseReset(w?.resets_at) }
  }
  const perModel: LimitsSnapshot['perModel'] = []
  for (const item of Array.isArray(body.limits) ? body.limits : []) {
    const name = item?.scope?.model?.display_name
    if (item?.group !== 'weekly' || typeof name !== 'string') continue
    perModel.push({ name, utilization: pct(item.percent) ?? 0, resetsAt: parseReset(item.resets_at) })
  }
  const extra = body.extra_usage ?? {}
  return {
    source: 'oauth-usage',
    fiveHour: win(body.five_hour),
    sevenDay: win(body.seven_day),
    perModel,
    overage:
      extra.is_enabled === true
        ? {
            enabled: true,
            utilization: pct(extra.utilization),
            usedCredits: extra.used_credits != null ? Number(extra.used_credits) / 100 : undefined,
            monthlyLimit: extra.monthly_limit != null ? Number(extra.monthly_limit) / 100 : undefined,
          }
        : { enabled: false },
    fetchedAt: Date.now(),
  }
}

export class UsageClient {
  private cached: LimitsSnapshot | null = null
  private cachedAt = 0
  private pausedUntil = 0
  private inflight: Promise<LimitsSnapshot | null> | null = null

  constructor(
    private readonly configDir: string,
    private readonly fetchImpl: typeof fetch,
    private readonly log: (msg: string) => void = () => undefined,
  ) {}

  last(): LimitsSnapshot | null {
    return this.cached
  }

  async get(force = false): Promise<LimitsSnapshot | null> {
    const now = Date.now()
    if (!force && this.cached && now - this.cachedAt < CACHE_MS) return this.cached
    if (now < this.pausedUntil) return this.cached
    if (this.inflight) return this.inflight
    this.inflight = this.fetchOnce().finally(() => (this.inflight = null))
    return this.inflight
  }

  private async fetchOnce(): Promise<LimitsSnapshot | null> {
    let token: string | undefined
    try {
      const raw = JSON.parse(await readFile(join(this.configDir, '.credentials.json'), 'utf8'))
      const cred = raw?.claudeAiOauth
      if (!cred?.accessToken) return this.cached
      // токен скоро истечёт — ждём, пока Claude Code его обновит сам
      if (cred.expiresAt && cred.expiresAt - Date.now() < 60_000) return this.cached
      token = String(cred.accessToken)
    } catch {
      return this.cached
    }
    try {
      const res = await this.fetchImpl(URL, {
        headers: { Authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20', Accept: 'application/json' },
      })
      if (res.status === 429) {
        // тот же адрес опрашивают расширения VS Code под тем же токеном — уважаем Retry-After
        const ra = Number(res.headers.get('retry-after'))
        const wait = Number.isFinite(ra) && ra > 0 ? Math.min(Math.max(ra * 1000, 60_000), 15 * 60_000) : BACKOFF_429_MS
        this.pausedUntil = Date.now() + wait
        this.log(`лимиты: 429, следующая попытка через ${Math.round(wait / 60_000)} мин`)
        return this.cached
      }
      if (!res.ok) {
        this.log(`лимиты: ответ ${res.status}`)
        return this.cached
      }
      this.cached = parseUsage((await res.json()) as Record<string, unknown>)
      this.cachedAt = Date.now()
      return this.cached
    } catch (e) {
      this.log(`лимиты: ${(e as Error).message}`)
      return this.cached
    }
  }
}

// «Работать только при подключённом VPN»: есть ли внутренняя сеть (офис или VPN). Признак — TCP-подключение к узлу
// внутренней сети по ПРИВАТНОМУ адресу: по умолчанию контроллер своего домена (USERDNSDOMAIN, LDAP 389). «Голый»
// connect — ни учётных данных, ни события входа в домен. Публичный адрес (такие хосты видны и снаружи) признаком сети
// не считается.
import { promises as dns } from 'node:dns'
import net from 'node:net'
import { isPrivateHost } from '@efpat/shared/accounts'
import type { AppSettings, VpnState } from '@efpat/shared'
import { t } from '@efpat/shared/i18n'

export type VpnSettings = AppSettings['vpn']

export interface ProbeResult {
  up: boolean
  address?: string
  reason?: string
}

/** Хост проверки: из настроек, иначе домен Windows (USERDNSDOMAIN); пусто — проверять нечего. */
export function vpnTarget(s: VpnSettings, env: NodeJS.ProcessEnv = process.env): { host: string; port: number } {
  return { host: (s.host.trim() || env.USERDNSDOMAIN || '').toLowerCase(), port: s.port }
}

function connect(address: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = net.connect({ host: address, port })
    const done = (ok: boolean) => {
      sock.destroy()
      resolve(ok)
    }
    sock.setTimeout(timeoutMs)
    sock.once('connect', () => done(true))
    sock.once('timeout', () => done(false))
    sock.once('error', () => done(false))
  })
}

/** Одна проба: имя → приватные адреса → первый, что принял TCP. */
export async function probe(host: string, port: number, timeoutMs = 2000): Promise<ProbeResult> {
  if (!host) return { up: false, reason: t('не задан адрес проверки (USERDNSDOMAIN пуст — укажите хост в настройках)') }
  let addrs: string[]
  try {
    addrs = (await dns.lookup(host, { all: true })).map((a) => a.address)
  } catch {
    return { up: false, reason: t('{host} не резолвится — внутреннего DNS нет', { host }) }
  }
  const priv = addrs.filter((a) => isPrivateHost(a))
  if (!priv.length) return { up: false, reason: t('{host} резолвится только в публичные адреса', { host }) }
  for (const a of priv) if (await connect(a, port, timeoutMs)) return { up: true, address: a }
  return { up: false, reason: t('{host}:{port} не отвечает', { host, port }) }
}

export interface VpnMonitorOptions {
  settings: () => VpnSettings
  onChange: (next: VpnState, prev: VpnState) => void
  log: (level: 'info' | 'warn', msg: string) => void
  /** подмена пробы в тестах */
  probe?: typeof probe
  /** повторы перед «сети нет»: один потерянный пакет не должен рвать сессии */
  retries?: number
  retryDelayMs?: number
}

/**
 * Проверка по таймеру, пока она включена. Перед объявлением «сети нет» — ещё `retries` попыток через `retryDelayMs`:
 * обрыв сессий из-за одного пропавшего ответа хуже, чем пара секунд задержки. Выключенная проверка — всегда «есть».
 */
export class VpnMonitor {
  private state: VpnState
  private timer: NodeJS.Timeout | null = null
  private running: Promise<VpnState> | null = null

  constructor(private readonly o: VpnMonitorOptions) {
    const s = o.settings()
    const { host, port } = vpnTarget(s)
    this.state = { required: s.required, up: true, target: host ? `${host}:${port}` : '', at: 0 }
  }

  current(): VpnState {
    return this.state
  }

  /** Новые настройки: перезапуск таймера и проверка сейчас (выключили — сразу «есть»). */
  apply(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    const s = this.o.settings()
    if (!s.required) {
      const { host, port } = vpnTarget(s)
      this.set({ required: false, up: true, target: host ? `${host}:${port}` : '', at: Date.now() })
      return
    }
    void this.check()
    this.timer = setInterval(() => void this.check(), s.intervalSec * 1000)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** Проверить сейчас (одна на всех: повторный вызов ждёт идущую). */
  check(): Promise<VpnState> {
    if (!this.running)
      this.running = this.run().finally(() => {
        this.running = null
      })
    return this.running
  }

  private async run(): Promise<VpnState> {
    const s = this.o.settings()
    const { host, port } = vpnTarget(s)
    const target = host ? `${host}:${port}` : ''
    if (!s.required) return this.set({ required: false, up: true, target, at: Date.now() })
    const p = this.o.probe ?? probe
    let r = await p(host, port)
    // был «есть» — прежде чем рвать сессии, переспросить
    for (let i = 0; !r.up && this.state.up && host && i < (this.o.retries ?? 2); i++) {
      await new Promise((res) => setTimeout(res, this.o.retryDelayMs ?? 700))
      r = await p(host, port)
    }
    return this.set({ required: true, up: r.up, target, ...(r.address ? { address: r.address } : {}), ...(r.reason ? { reason: r.reason } : {}), at: Date.now() })
  }

  private set(next: VpnState): VpnState {
    const prev = this.state
    this.state = next
    if (prev.up !== next.up || prev.required !== next.required || prev.target !== next.target) {
      this.o.log(next.up ? 'info' : 'warn', `VPN: ${!next.required ? 'проверка выключена' : next.up ? `есть (${next.address})` : `нет — ${next.reason ?? ''}`}`)
      this.o.onChange(next, prev)
    }
    return next
  }
}

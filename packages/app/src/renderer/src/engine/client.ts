import type { RpcPeer } from '@efpat/shared'
import type { AgentEnvelope, LimitsSnapshot } from '@efpat/shared/agent'
import { createPortClient } from '../ports/portClient'

/** Канал к утилите engine: агентские сессии и лимиты подписки. */
const client = createPortClient('engine')

let lastLimits: LimitsSnapshot | null = null
client.on<LimitsSnapshot>('limits.updated', (l) => (lastLimits = l))

export function engine(): Promise<RpcPeer> {
  return client.peer()
}

export function engineCall<T>(method: string, params?: unknown): Promise<T> {
  return client.call<T>(method, params)
}

export function onAgentEvent(l: (env: AgentEnvelope) => void): () => void {
  return client.on('agent.event', l)
}

export function onLimits(l: (s: LimitsSnapshot) => void): () => void {
  const off = client.on('limits.updated', l)
  if (lastLimits) l(lastLimits)
  return off
}

/** Последние известные лимиты подписки (null — ещё не приходили). */
export function currentLimits(): LimitsSnapshot | null {
  return lastLimits
}

export function onEngineReconnect(l: () => void): () => void {
  return client.onReconnect(l)
}

/** Любое событие движка (вход в аккаунт и т.п.) — через тот же единственный канал. */
export function onEngineEvent<T>(event: string, l: (payload: T) => void): () => void {
  return client.on<T>(event, l)
}

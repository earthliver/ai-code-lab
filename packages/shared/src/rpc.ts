/**
 * Простой RPC поверх любого порта сообщений (MessagePortMain, parentPort утилиты, MessagePort окна).
 * Запрос: {t:'req', id, method, params}; ответ: {t:'res', id, ok, value|error}; событие: {t:'evt', name, payload}.
 * Код не зависит от Electron — порт подаётся адаптером.
 */
import { t } from './i18n'

export interface PortLike {
  postMessage(message: unknown): void
  onMessage(listener: (data: unknown) => void): () => void
}

export interface RpcError {
  code: string
  message: string
}

type Req = { t: 'req'; id: number; method: string; params: unknown }
type Res = { t: 'res'; id: number; ok: true; value: unknown } | { t: 'res'; id: number; ok: false; error: RpcError }
type Evt = { t: 'evt'; name: string; payload: unknown }
export type RpcMessage = Req | Res | Evt

export type Handlers = Record<string, (params: any) => unknown | Promise<unknown>>

export class RpcFailure extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

function isMsg(data: unknown): data is RpcMessage {
  return typeof data === 'object' && data !== null && 't' in data
}

export class RpcPeer {
  private seq = 0
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>()
  private listeners = new Map<string, Set<(payload: any) => void>>()
  private readonly dispose: () => void

  constructor(
    private readonly port: PortLike,
    private readonly handlers: Handlers = {},
  ) {
    this.dispose = port.onMessage((data) => void this.onData(data))
  }

  call<T = unknown>(method: string, params?: unknown): Promise<T> {
    const id = ++this.seq
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject })
      this.port.postMessage({ t: 'req', id, method, params } satisfies Req)
    })
  }

  emit(name: string, payload?: unknown): void {
    this.port.postMessage({ t: 'evt', name, payload } satisfies Evt)
  }

  on<T = unknown>(name: string, listener: (payload: T) => void): () => void {
    let set = this.listeners.get(name)
    if (!set) this.listeners.set(name, (set = new Set()))
    set.add(listener)
    return () => set!.delete(listener)
  }

  close(): void {
    this.dispose()
    for (const p of this.pending.values()) p.reject(new RpcFailure('CLOSED', t('Канал закрыт')))
    this.pending.clear()
  }

  private async onData(data: unknown): Promise<void> {
    if (!isMsg(data)) return
    if (data.t === 'res') {
      const p = this.pending.get(data.id)
      if (!p) return
      this.pending.delete(data.id)
      if (data.ok) p.resolve(data.value)
      else p.reject(new RpcFailure(data.error.code, data.error.message))
      return
    }
    if (data.t === 'evt') {
      const set = this.listeners.get(data.name)
      if (set) for (const l of set) l(data.payload)
      return
    }
    const handler = this.handlers[data.method]
    if (!handler) {
      this.port.postMessage({
        t: 'res',
        id: data.id,
        ok: false,
        error: { code: 'NO_METHOD', message: t('Неизвестный метод {method}', { method: data.method }) },
      } satisfies Res)
      return
    }
    try {
      const value = await handler(data.params)
      this.port.postMessage({ t: 'res', id: data.id, ok: true, value } satisfies Res)
    } catch (err) {
      const e = err as { code?: string; message?: string }
      this.port.postMessage({
        t: 'res',
        id: data.id,
        ok: false,
        error: { code: e.code ?? 'INTERNAL', message: e.message ?? String(err) },
      } satisfies Res)
    }
  }
}

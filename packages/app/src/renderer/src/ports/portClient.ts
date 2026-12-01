import { RpcPeer, type PortLike } from '@efpat/shared'

/**
 * Связь окна с утилитой (engine, history) по MessagePort. Порт приносит preload (сообщение efpat:port
 * с именем утилиты); после перезагрузки окна или перезапуска утилиты приходит новый порт — клиент
 * переподключается сам, подписки на события переносятся на новый канал.
 */
export interface PortClient {
  peer(): Promise<RpcPeer>
  call<T>(method: string, params?: unknown): Promise<T>
  on<T>(event: string, listener: (payload: T) => void): () => void
  onReconnect(listener: () => void): () => void
}

function portLike(port: MessagePort): PortLike {
  return {
    postMessage: (m) => port.postMessage(m),
    onMessage: (listener) => {
      const h = (e: MessageEvent) => listener(e.data)
      port.addEventListener('message', h)
      port.start()
      return () => port.removeEventListener('message', h)
    },
  }
}

export function createPortClient(name: string): PortClient {
  let current: RpcPeer | null = null
  let waiters: ((p: RpcPeer) => void)[] = []
  const listeners = new Map<string, Set<(payload: unknown) => void>>()
  const reconnects = new Set<() => void>()

  const bind = (p: RpcPeer, event: string) => p.on(event, (payload) => listeners.get(event)?.forEach((l) => l(payload)))

  window.addEventListener('message', (e: MessageEvent) => {
    const d = e.data as { type?: string; name?: string } | undefined
    if (e.source !== window || d?.type !== 'efpat:port' || d.name !== name || !e.ports[0]) return
    const reconnect = !!current
    current?.close()
    const p = new RpcPeer(portLike(e.ports[0]))
    for (const event of listeners.keys()) bind(p, event)
    current = p
    waiters.forEach((w) => w(p))
    waiters = []
    if (reconnect) reconnects.forEach((l) => l())
  })

  const peer = () => (current ? Promise.resolve(current) : new Promise<RpcPeer>((resolve) => waiters.push(resolve)))

  return {
    peer,
    call: async <T>(method: string, params?: unknown) => (await peer()).call<T>(method, params),
    on: <T>(event: string, listener: (payload: T) => void) => {
      let set = listeners.get(event)
      if (!set) {
        set = new Set()
        listeners.set(event, set)
        if (current) bind(current, event)
      }
      set.add(listener as (p: unknown) => void)
      return () => set!.delete(listener as (p: unknown) => void)
    },
    onReconnect: (l) => {
      reconnects.add(l)
      return () => reconnects.delete(l)
    },
  }
}

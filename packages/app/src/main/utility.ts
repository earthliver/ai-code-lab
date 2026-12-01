import { utilityProcess, type MessagePortMain, type UtilityProcess } from 'electron'
import { RpcPeer, type Handlers, type PortLike } from '@efpat/shared'
import { log } from './log'

export interface UtilityHandle {
  readonly name: string
  rpc(): RpcPeer
  ready(): Promise<void>
  pid(): number | undefined
  stop(): void
  /**
   * Убить и сразу запустить заново, не дожидаясь выхода: процесс, чей поток застрял в ядре (облачная папка),
   * может завершаться долго — его выход уже ничего не перезапускает.
   */
  restart(): void
  /** передать порт MessageChannel в утилиту */
  postPort(message: unknown, port: MessagePortMain): void
  /** вызывается при каждом (пере)запуске утилиты */
  onReady(cb: () => void): void
}

type Level = 'debug' | 'info' | 'warn' | 'error'

/** Утилиты пишут JSON-строки с уровнем — переносим их в журнал main с тем же уровнем. */
function forward(name: string, fallback: Level) {
  return (d: Buffer) => {
    for (const line of d.toString().split(/\r?\n/)) {
      if (!line.trim()) continue
      let level: Level = fallback
      let msg = line
      try {
        const j = JSON.parse(line) as { level?: string; msg?: unknown }
        if (typeof j.msg === 'string') {
          msg = j.msg
          if (j.level === 'debug' || j.level === 'info' || j.level === 'warn' || j.level === 'error') level = j.level
        }
      } catch {
        // не JSON — пишем как есть
      }
      log[level](`[${name}] ${msg}`)
    }
  }
}

/**
 * Запускает утилиту и держит её живой: при падении перезапускает с паузой (1, 2, 4… до 30 с).
 * Методы, которые утилита вызывает у main, передаются в handlers.
 */
export function startUtility(name: string, modulePath: string, env: NodeJS.ProcessEnv, handlers: Handlers = {}): UtilityHandle {
  let proc: UtilityProcess | undefined
  let peer: RpcPeer | undefined
  let stopped = false
  let backoff = 1000
  let readyResolve!: () => void
  let readyPromise = new Promise<void>((r) => (readyResolve = r))
  const readyCbs: (() => void)[] = []

  const spawn = () => {
    proc = utilityProcess.fork(modulePath, [], { serviceName: `AI Code Lab ${name}`, env, stdio: 'pipe' })
    const p = proc
    p.stdout?.on('data', forward(name, 'debug'))
    p.stderr?.on('data', forward(name, 'warn'))
    const port: PortLike = {
      postMessage: (m) => p.postMessage(m),
      onMessage: (listener) => {
        const h = (data: unknown) => listener(data)
        p.on('message', h)
        return () => p.off('message', h)
      },
    }
    const own = new RpcPeer(port, handlers)
    peer = own
    own.on('ready', () => {
      backoff = 1000
      readyResolve()
      readyCbs.forEach((cb) => cb())
    })
    p.on('exit', (code) => {
      own.close()
      if (stopped || p !== proc) return
      log.warn(`утилита ${name} завершилась с кодом ${code}, перезапуск через ${backoff} мс`)
      readyPromise = new Promise<void>((r) => (readyResolve = r))
      setTimeout(spawn, backoff)
      backoff = Math.min(backoff * 2, 30_000)
    })
  }
  spawn()

  return {
    name,
    rpc: () => peer!,
    ready: () => readyPromise,
    pid: () => proc?.pid,
    stop: () => {
      stopped = true
      proc?.kill()
    },
    restart: () => {
      if (stopped) return
      const old = proc
      const oldPeer = peer
      readyPromise = new Promise<void>((r) => (readyResolve = r))
      spawn()
      oldPeer?.close()
      old?.kill()
    },
    postPort: (message, port) => proc?.postMessage(message, [port]),
    onReady: (cb) => readyCbs.push(cb),
  }
}

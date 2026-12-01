import { createPortClient } from '../ports/portClient'

/** Канал к утилите terminal (псевдотерминалы node-pty). */
const client = createPortClient('terminal')

export interface TermInfo {
  id: string
  pid: number
  shell: string
  cwd: string
}

export interface TermAttach {
  tail: string
  exited: boolean
  exitCode?: number
  shell: string
  cwd: string
  pid: number
}

export function termCall<T>(method: string, params?: unknown): Promise<T> {
  return client.call<T>(method, params)
}

export function onTermData(l: (e: { id: string; data: string }) => void): () => void {
  return client.on('term.data', l)
}

export function onTermExit(l: (e: { id: string; exitCode: number }) => void): () => void {
  return client.on('term.exit', l)
}

/** Утилита перезапустилась (сбой) — её терминалы пропали, вкладки начинают сеанс заново. */
export function onTermReconnect(l: () => void): () => void {
  return client.onReconnect(l)
}

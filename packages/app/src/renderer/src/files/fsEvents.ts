import { onEvent } from '../ipc'

type Listener = (paths: string[]) => void
const listeners = new Set<Listener>()
let attached = false

/** Одна подписка на fs.changed из main, раздаётся всем, кто слушает изменения файлов. */
export function onFsChanged(l: Listener): () => void {
  if (!attached) {
    attached = true
    onEvent('fs.changed', (e) => listeners.forEach((fn) => fn(e.paths)))
  }
  listeners.add(l)
  return () => listeners.delete(l)
}

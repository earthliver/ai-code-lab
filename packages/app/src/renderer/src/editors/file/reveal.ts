import type { FileParams } from './FileEditor'
import { openEditor } from '../registry'
import { normalizePath } from '../../files/paths'

/**
 * Открыть файл на нужной строке (пункт плана, улика). Вкладка могла быть уже открыта или ещё не
 * создать Monaco — тогда строка ждёт в pending, и CodeView заберёт её при создании.
 */
const pending = new Map<string, number>()
const listeners = new Set<(path: string, line: number) => void>()

export function openFileAt(path: string, line?: number): void {
  const key = normalizePath(path).toLowerCase()
  if (line) pending.set(key, line)
  const panel = openEditor('file', { path, mode: 'source' } satisfies FileParams)
  // markdown открыт превью — для перехода к строке нужен исходник
  const p = panel?.params as (FileParams & Record<string, unknown>) | undefined
  if (panel && p && p.mode !== 'source') panel.api.updateParameters({ ...p, mode: 'source' })
  if (line) listeners.forEach((l) => l(key, line))
}

/** строка, которую ждёт этот файл (забирается один раз) */
export function takePendingLine(path: string): number | undefined {
  const key = normalizePath(path).toLowerCase()
  const line = pending.get(key)
  pending.delete(key)
  return line
}

export function onRevealLine(l: (pathKey: string, line: number) => void): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}

export function pathKey(path: string): string {
  return normalizePath(path).toLowerCase()
}

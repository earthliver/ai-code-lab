// Утилита watcher: всё наблюдение за файлами (fs.watch) — вне main. На каждое событие в наблюдаемой папке
// libuv вызывает GetLongPathNameW; если событие пришло из облачной папки (Nextcloud, OneDrive), вызов ждёт
// облачного клиента и может не вернуться никогда. Пусть ждёт эта утилита — main её перезапустит, а окно живо.
// С main — управляющий RPC по parentPort: watch.set / watch.clear / ping, события changed {id, paths}.
import { watch, type FSWatcher } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { RpcPeer } from '@efpat/shared'
import { createExcluder } from '@efpat/files'
import { parentPortLike } from '../utility-port'

const log = (level: string, msg: string) => {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, src: 'watcher', msg })
  ;(level === 'error' || level === 'warn' ? console.error : console.log)(line)
}

/** Сколько путей отдаём за раз: больше — значит, поменялось «всё» (checkout, сборка), шлём корни. */
const MAX_PATHS = 2000

const SetSchema = z.object({
  id: z.string().regex(/^[\w-]{1,40}$/),
  roots: z.array(z.object({ path: z.string().min(1).max(2000), recursive: z.boolean() })).max(500),
  ignore: z.array(z.string().max(500)).max(200),
  debounceMs: z.number().int().min(10).max(5000).optional(),
})

interface WatchSet {
  watchers: FSWatcher[]
  roots: string[]
  pending: Set<string>
  overflow: boolean
  timer?: NodeJS.Timeout
}
const sets = new Map<string, WatchSet>()

function clear(id: string): void {
  const s = sets.get(id)
  if (!s) return
  clearTimeout(s.timer)
  for (const w of s.watchers) w.close()
  sets.delete(id)
}

function flush(id: string, s: WatchSet): void {
  if (sets.get(id) !== s) return
  const paths = s.overflow ? s.roots : [...s.pending]
  s.pending.clear()
  s.overflow = false
  if (paths.length) control.emit('changed', { id, paths })
}

function set(p: unknown): { watching: number; failed: number } {
  const o = SetSchema.parse(p)
  clear(o.id)
  const ignore = createExcluder(o.ignore)
  const s: WatchSet = { watchers: [], roots: o.roots.map((r) => r.path), pending: new Set(), overflow: false }
  sets.set(o.id, s)
  let failed = 0
  for (const root of o.roots) {
    try {
      const w = watch(root.path, { recursive: root.recursive }, (_event, name) => {
        if (!name) return
        const rel = String(name)
        if (ignore(rel)) return
        if (s.pending.size < MAX_PATHS) s.pending.add(join(root.path, rel))
        else s.overflow = true
        clearTimeout(s.timer)
        s.timer = setTimeout(() => flush(o.id, s), o.debounceMs ?? 150)
      })
      w.on('error', (e) => log('warn', `наблюдение за ${root.path}: ${e.message}`))
      s.watchers.push(w)
    } catch (e) {
      failed++
      log('warn', `не удалось наблюдать за ${root.path}: ${(e as Error).message}`)
    }
  }
  return { watching: s.watchers.length, failed }
}

const control = new RpcPeer(parentPortLike(), {
  ping: () => ({ pid: process.pid, sets: sets.size }),
  'watch.set': (p: unknown) => set(p),
  'watch.clear': (p: { id?: unknown }) => {
    if (typeof p?.id === 'string') clear(p.id)
    return true
  },
  shutdown: () => {
    for (const id of [...sets.keys()]) clear(id)
    return true
  },
})

process.on('uncaughtException', (err) => log('error', `uncaught: ${err.stack ?? err.message}`))
process.on('unhandledRejection', (err) => log('error', `unhandled: ${String((err as Error)?.stack ?? err)}`))

control.emit('ready', { pid: process.pid })

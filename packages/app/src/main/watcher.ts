import { EventEmitter } from 'node:events'
import type { WatchRoot } from '@efpat/files'
import { log } from './log'
import type { UtilityHandle } from './utility'

interface WatchParams {
  id: string
  roots: WatchRoot[]
  ignore: string[]
  debounceMs?: number
}

const PING_EVERY = 15_000
const PING_TIMEOUT = 5_000
/** Столько зависаний за HANG_WINDOW — и наблюдение выключается до перезапуска приложения. */
const MAX_HANGS = 3
const HANG_WINDOW = 10 * 60_000

/**
 * Наблюдение за файлами через утилиту watcher (сам fs.watch в main не живёт — см. watcher-host).
 * Наборы по id («files», «git») запоминаются и отправляются заново после каждого перезапуска утилиты.
 * Сторож пингует утилиту: не ответила — поток застрял в облачной папке, перезапускаем.
 */
export class WatchService extends EventEmitter<{ changed: [string, string[]] }> {
  private util: UtilityHandle | undefined
  private ready = false
  private sets = new Map<string, WatchParams>()
  private hangs: number[] = []
  private timer: NodeJS.Timeout | undefined
  private disabled = false

  attach(util: UtilityHandle): void {
    this.util = util
    util.onReady(() => {
      this.ready = true
      util.rpc().on<{ id: string; paths: string[] }>('changed', (e) => {
        if (e && typeof e.id === 'string' && Array.isArray(e.paths)) this.emit('changed', e.id, e.paths.filter((p) => typeof p === 'string'))
      })
      for (const p of this.sets.values()) this.send(p)
    })
    this.timer = setInterval(() => void this.check(), PING_EVERY)
    this.timer.unref()
  }

  set(id: string, roots: WatchRoot[], ignore: string[], debounceMs?: number): void {
    const p = { id, roots, ignore, debounceMs }
    this.sets.set(id, p)
    if (this.ready) this.send(p)
  }

  private send(p: WatchParams): void {
    if (this.disabled || !this.util) return
    void this.util
      .rpc()
      .call<{ watching: number; failed: number }>('watch.set', p)
      .then((r) => {
        if (r.failed) log.warn(`наблюдение «${p.id}»: ${r.watching} папок, не удалось — ${r.failed}`)
      })
      .catch((e) => log.warn(`наблюдение «${p.id}»: ${(e as Error).message}`))
  }

  private async check(): Promise<void> {
    if (!this.util || !this.ready || this.disabled) return
    let timer: NodeJS.Timeout | undefined
    const alive = await Promise.race([
      this.util.rpc().call('ping').then(() => true, () => true),
      new Promise<boolean>((r) => (timer = setTimeout(() => r(false), PING_TIMEOUT))),
    ])
    clearTimeout(timer)
    if (alive) return
    const now = Date.now()
    this.hangs = [...this.hangs.filter((t) => now - t < HANG_WINDOW), now]
    this.ready = false
    if (this.hangs.length >= MAX_HANGS) {
      this.disabled = true
      clearInterval(this.timer)
      this.util.stop()
      log.error('наблюдение за файлами выключено: утилита зависает раз за разом (облачная папка в рабочей области?). Обновление проводника — вручную')
      return
    }
    log.warn('наблюдение за файлами не отвечает — перезапуск утилиты')
    this.util.restart()
  }
}

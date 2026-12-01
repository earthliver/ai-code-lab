import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/** Чтение JSON: нет файла или он битый — undefined (битый откладывается рядом с суффиксом .broken). */
export function readJson(file: string): unknown {
  if (!existsSync(file)) return undefined
  try {
    // BOM пишут Блокнот и Set-Content -Encoding utf8 (PowerShell 5.1) — без среза файл, правленный руками, ушёл бы в .broken
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
  } catch {
    try {
      renameSync(file, `${file}.broken-${Date.now()}`)
    } catch {
      // не удалось отложить — просто начнём с чистого
    }
    return undefined
  }
}

const sleepSync = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

/**
 * Переименование поверх с повторами: в Windows только что записанный файл на мгновение держат антивирус или
 * индексатор — rename отвечает EPERM / EACCES / EBUSY. Повторы с нарастающей паузой, всего около 1,5 с.
 */
export function renameRetry(from: string, to: string, rename: (a: string, b: string) => void = renameSync): void {
  for (let attempt = 0; ; attempt++) {
    try {
      rename(from, to)
      return
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code
      if (attempt >= 9 || (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY')) throw e
      sleepSync(Math.min(10 * 2 ** attempt, 300))
    }
  }
}

/** Атомарная запись: во временный файл, затем переименование поверх. */
export function writeJsonAtomic(file: string, data: unknown, rename?: (a: string, b: string) => void): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}`
  writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
  renameRetry(tmp, file, rename)
}

/** Отложенная запись: частые изменения (раскладка) пишутся не чаще раза в delay мс. */
export function debouncedWriter(delay: number): (file: string, data: unknown) => void {
  const timers = new Map<string, NodeJS.Timeout>()
  const pending = new Map<string, unknown>()
  return (file, data) => {
    pending.set(file, data)
    clearTimeout(timers.get(file))
    timers.set(
      file,
      setTimeout(() => {
        timers.delete(file)
        writeJsonAtomic(file, pending.get(file))
        pending.delete(file)
      }, delay),
    )
  }
}

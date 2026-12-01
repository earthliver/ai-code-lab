import { appendFileSync, existsSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { redactSecrets } from '@efpat/shared'

/** Логи — JSON-строки, 5 файлов по 5 МБ, секреты вычищаются до записи. */
const MAX_BYTES = 5 * 1024 * 1024
const KEEP = 5
let file: string | undefined

export function initLog(dir: string, name = 'main'): void {
  file = join(dir, `${name}.log`)
}

function rotate(f: string): void {
  try {
    if (!existsSync(f) || statSync(f).size < MAX_BYTES) return
    const last = `${f}.${KEEP - 1}`
    if (existsSync(last)) unlinkSync(last)
    for (let i = KEEP - 2; i >= 1; i--) if (existsSync(`${f}.${i}`)) renameSync(`${f}.${i}`, `${f}.${i + 1}`)
    renameSync(f, `${f}.1`)
  } catch {
    // ротация не должна ронять приложение
  }
}

function write(level: string, msg: string, extra?: unknown): void {
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    msg: redactSecrets(msg),
    ...(extra === undefined ? {} : { extra: redactSecrets(JSON.stringify(extra)) }),
  })
  if (process.env.EFPAT_LOG_STDOUT || !file) console.log(line)
  if (!file) return
  rotate(file)
  try {
    appendFileSync(file, line + '\n')
  } catch {
    // нет диска — не повод падать
  }
}

export const log = {
  debug: (msg: string, extra?: unknown) => write('debug', msg, extra),
  info: (msg: string, extra?: unknown) => write('info', msg, extra),
  warn: (msg: string, extra?: unknown) => write('warn', msg, extra),
  error: (msg: string, extra?: unknown) => write('error', msg, extra),
}

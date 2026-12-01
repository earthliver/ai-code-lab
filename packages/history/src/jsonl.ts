import { open } from 'node:fs/promises'
import { createHash } from 'node:crypto'

export interface Line {
  text: string
  /** смещение начала строки в байтах */
  off: number
  /** длина строки в байтах без перевода строки */
  len: number
}

const CHUNK = 1 << 20

/**
 * Строки JSONL начиная с байта start. Незавершённый хвост (файл ещё пишется) не отдаётся,
 * если он не разбирается как JSON целиком. В конце onEnd получает смещение после последней
 * отданной строки — с него продолжится следующее чтение.
 */
export async function* readLines(path: string, start: number, onEnd: (offset: number) => void): AsyncGenerator<Line> {
  const fh = await open(path, 'r')
  try {
    let pos = start
    let carry: Buffer = Buffer.alloc(0)
    let carryOff = start
    const buf = Buffer.allocUnsafe(CHUNK)
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, CHUNK, pos)
      if (bytesRead === 0) break
      pos += bytesRead
      const data = carry.length ? Buffer.concat([carry, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead)
      let lineStart = 0
      for (;;) {
        const nl = data.indexOf(10, lineStart)
        if (nl < 0) break
        let end = nl
        if (end > lineStart && data[end - 1] === 13) end--
        if (end > lineStart) yield { text: data.toString('utf8', lineStart, end), off: carryOff + lineStart, len: end - lineStart }
        lineStart = nl + 1
      }
      carryOff += lineStart
      carry = Buffer.from(data.subarray(lineStart))
    }
    if (carry.length) {
      const text = carry.toString('utf8').trimEnd()
      if (text && isJson(text)) {
        yield { text, off: carryOff, len: carry.length }
        carryOff += carry.length
      }
    }
    onEnd(carryOff)
  } finally {
    await fh.close()
  }
}

function isJson(s: string): boolean {
  try {
    JSON.parse(s)
    return true
  } catch {
    return false
  }
}

/** Байты файла [off, off+len) как строка UTF-8 — исходная запись для «показать полностью». */
export async function readRange(path: string, off: number, len: number): Promise<string> {
  const fh = await open(path, 'r')
  try {
    const buf = Buffer.allocUnsafe(len)
    const { bytesRead } = await fh.read(buf, 0, len, off)
    return buf.toString('utf8', 0, bytesRead)
  } finally {
    await fh.close()
  }
}

export const HEAD_BYTES = 64 * 1024

/**
 * Хеш первых len байт (не больше 64 КБ). Растущий файл сверяется по той же длине, что и в прошлый
 * раз: если начало сменилось, файл переписан и индексируется заново.
 */
export async function headHash(path: string, len = HEAD_BYTES): Promise<string> {
  const fh = await open(path, 'r')
  try {
    const buf = Buffer.allocUnsafe(Math.min(len, HEAD_BYTES))
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0)
    return createHash('sha1').update(buf.subarray(0, bytesRead)).digest('hex').slice(0, 16)
  } finally {
    await fh.close()
  }
}

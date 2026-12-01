import { open } from 'node:fs/promises'

export type HeadTail = { head: string; tail: string; size: number; mtimeMs: number }

/**
 * Читает начало и конец файла, не поднимая в память середину: транскрипты субагентов бывают
 * по полмегабайта и больше, а нужны только первый запрос и последние записи.
 */
export async function readHeadTail(filePath: string, headBytes: number, tailBytes: number): Promise<HeadTail> {
  const fh = await open(filePath, 'r')
  try {
    const stat = await fh.stat()
    const size = stat.size
    const mtimeMs = stat.mtimeMs
    if (size === 0) return { head: '', tail: '', size, mtimeMs }
    if (size <= headBytes + tailBytes) {
      const buf = Buffer.alloc(size)
      await fh.read(buf, 0, size, 0)
      return { head: buf.toString('utf8'), tail: '', size, mtimeMs }
    }
    const headBuf = Buffer.alloc(headBytes)
    await fh.read(headBuf, 0, headBytes, 0)
    const tailBuf = Buffer.alloc(tailBytes)
    await fh.read(tailBuf, 0, tailBytes, size - tailBytes)
    return { head: headBuf.toString('utf8'), tail: tailBuf.toString('utf8'), size, mtimeMs }
  } finally {
    await fh.close()
  }
}

/** Целые JSON-строки из куска файла. dropLeadingPartial отрезает обрубок, которым начинается хвост. */
export function linesOf(chunk: string, dropLeadingPartial: boolean): string[] {
  if (!chunk) return []
  const parts = chunk.split(/\r?\n/)
  if (dropLeadingPartial && parts.length && !parts[0]!.startsWith('{')) parts.shift()
  return parts.filter((l) => l.startsWith('{'))
}

export type Rec = Record<string, unknown>

export function parseLine(line: string): Rec | undefined {
  try {
    const o = JSON.parse(line) as unknown
    return o && typeof o === 'object' ? (o as Rec) : undefined
  } catch {
    return undefined
  }
}

export function textFromContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((b) => b && typeof b === 'object' && (b as { type?: string }).type === 'text')
    .map((b) => String((b as { text?: unknown }).text ?? ''))
    .join(' ')
}

export function truncate(s: string, max: number): string {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length <= max ? one : one.slice(0, max - 1) + '…'
}

export function tsOf(rec: Rec): number | undefined {
  const t = rec.timestamp
  if (typeof t !== 'string') return undefined
  const ms = Date.parse(t)
  return Number.isFinite(ms) ? ms : undefined
}

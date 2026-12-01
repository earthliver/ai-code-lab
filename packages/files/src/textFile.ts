import { createReadStream } from 'node:fs'
import { copyFile, mkdir, open, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { t } from '@efpat/shared/i18n'
import { decode, detectEncoding, encode, looksBinary, type Encoding } from './encoding'
import { applyEol, detectEol, type Eol } from './eol'

export const READONLY_LIMIT = 20 * 1024 * 1024
export const TRUNCATE_LIMIT = 50 * 1024 * 1024
export const TRUNCATE_HEAD = 5 * 1024 * 1024

export interface TextFileContent {
  path: string
  text: string
  encoding: Encoding
  eol: Eol
  mixedEol: boolean
  /** mtime+size — для обнаружения изменений на диске */
  etag: string
  size: number
  binary: boolean
  readOnly: boolean
  /** показана только начальная часть файла */
  truncated: boolean
}

export function etagOf(st: { mtimeMs: number; size: number }): string {
  return `${Math.floor(st.mtimeMs)}-${st.size}`
}

async function readHead(path: string, bytes: number): Promise<Buffer> {
  const fh = await open(path, 'r')
  try {
    const buf = Buffer.alloc(bytes)
    const { bytesRead } = await fh.read(buf, 0, bytes, 0)
    return buf.subarray(0, bytesRead)
  } finally {
    await fh.close()
  }
}

export interface ReadOptions {
  /** принудительная кодировка (команда «Открыть заново в кодировке») */
  encoding?: Encoding
  /** кодировка для файлов не в UTF-8 без BOM */
  fallback?: Encoding
}

export async function readTextFile(path: string, opts: ReadOptions = {}): Promise<TextFileContent> {
  const st = await stat(path)
  if (st.isDirectory()) throw Object.assign(new Error(t('Это папка, а не файл')), { code: 'EISDIR' })
  const truncated = st.size > TRUNCATE_LIMIT
  const buf = truncated ? await readHead(path, TRUNCATE_HEAD) : await readFile(path)
  const binary = looksBinary(buf)
  const encoding = opts.encoding ?? detectEncoding(buf, opts.fallback)
  const text = binary ? '' : decode(buf, encoding)
  const { eol, mixed } = detectEol(text)
  return {
    path,
    text,
    encoding,
    eol,
    mixedEol: mixed,
    etag: etagOf(st),
    size: st.size,
    binary,
    readOnly: truncated || st.size > READONLY_LIMIT,
    truncated,
  }
}

export interface WriteOptions {
  encoding: Encoding
  eol: Eol
  /** etag, с которым файл был прочитан; если на диске другой — конфликт */
  expectedEtag?: string
  /** папка для резервной копии перед перезаписью */
  backupDir?: string
  /** записать, даже если файл изменился на диске */
  force?: boolean
}

export type WriteResult = { ok: true; etag: string } | { ok: false; conflict: { etag: string; size: number } }

/**
 * Запись на месте (не через переименование: так безопаснее для синхронизации Nextcloud/OneDrive),
 * с проверкой etag и резервной копией прежней версии.
 */
export async function writeTextFile(path: string, text: string, opts: WriteOptions): Promise<WriteResult> {
  let existed = true
  try {
    const st = await stat(path)
    const cur = etagOf(st)
    if (!opts.force && opts.expectedEtag && cur !== opts.expectedEtag) return { ok: false, conflict: { etag: cur, size: st.size } }
  } catch {
    existed = false
  }
  if (existed && opts.backupDir) {
    await mkdir(opts.backupDir, { recursive: true })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    await copyFile(path, join(opts.backupDir, `${stamp}_${basename(path)}`)).catch(() => undefined)
  }
  await mkdir(dirname(path), { recursive: true })
  const bytes = encode(applyEol(text, opts.eol), opts.encoding)
  await writeFile(path, bytes)
  return { ok: true, etag: etagOf(await stat(path)) }
}

/** Байт-в-байт: прочитать поток целиком (для тестов и сравнения). */
export function readAllBytes(path: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    createReadStream(path)
      .on('data', (c) => chunks.push(c as Buffer))
      .on('end', () => resolve(Buffer.concat(chunks)))
      .on('error', reject)
  })
}

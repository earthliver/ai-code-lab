import iconv from 'iconv-lite'
import jschardet from 'jschardet'
import { t } from '@efpat/shared/i18n'

/** Кодировки, которые понимает редактор. utf8bom — UTF-8 с BOM (нужен .ps1 с кириллицей). */
export type Encoding = 'utf8' | 'utf8bom' | 'utf16le' | 'utf16be' | 'windows1251' | 'windows1252' | 'cp866' | 'koi8r' | 'iso88591'

export const ENCODING_LABELS: Record<Encoding, string> = {
  utf8: 'UTF-8',
  utf8bom: t('UTF-8 с BOM'),
  utf16le: 'UTF-16 LE',
  utf16be: 'UTF-16 BE',
  windows1251: 'Windows-1251',
  windows1252: 'Windows-1252',
  cp866: 'DOS-866',
  koi8r: 'KOI8-R',
  iso88591: 'ISO-8859-1',
}

const ICONV: Record<Encoding, string> = {
  utf8: 'utf8',
  utf8bom: 'utf8',
  utf16le: 'utf16le',
  utf16be: 'utf16be',
  windows1251: 'win1251',
  windows1252: 'win1252',
  cp866: 'cp866',
  koi8r: 'koi8-r',
  iso88591: 'iso-8859-1',
}

const BOM_UTF8 = Buffer.from([0xef, 0xbb, 0xbf])
const BOM_UTF16LE = Buffer.from([0xff, 0xfe])
const BOM_UTF16BE = Buffer.from([0xfe, 0xff])

export function detectBom(buf: Buffer): Encoding | null {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return 'utf8bom'
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return 'utf16le'
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return 'utf16be'
  return null
}

function isValidUtf8(buf: Buffer): boolean {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf)
    return true
  } catch {
    return false
  }
}

/** Двоичный ли файл: NUL в первых 8 КБ (если это не UTF-16 с BOM). */
export function looksBinary(buf: Buffer): boolean {
  if (detectBom(buf)?.startsWith('utf16')) return false
  const n = Math.min(buf.length, 8192)
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true
  return false
}

const CHARDET_MAP: Record<string, Encoding> = {
  'windows-1251': 'windows1251',
  'windows-1252': 'windows1252',
  'iso-8859-1': 'iso88591',
  'koi8-r': 'koi8r',
  ibm866: 'cp866',
  'utf-16le': 'utf16le',
  'utf-16be': 'utf16be',
}

/**
 * Кодировка файла: BOM → строгий UTF-8 → jschardet (только если уверен) → кодировка по умолчанию
 * для файлов не в UTF-8 (на этой машине — Windows-1251).
 */
export function detectEncoding(buf: Buffer, fallback: Encoding = 'windows1251'): Encoding {
  const bom = detectBom(buf)
  if (bom) return bom
  if (isValidUtf8(buf)) return 'utf8'
  const sample = buf.subarray(0, 64 * 1024)
  const guess = jschardet.detect(sample)
  const mapped = guess?.encoding ? CHARDET_MAP[guess.encoding.toLowerCase()] : undefined
  if (mapped && (guess.confidence ?? 0) >= 0.8) return mapped
  return fallback
}

export function decode(buf: Buffer, enc: Encoding): string {
  let body = buf
  if (enc === 'utf8bom' && buf.subarray(0, 3).equals(BOM_UTF8)) body = buf.subarray(3)
  if (enc === 'utf16le' && buf.subarray(0, 2).equals(BOM_UTF16LE)) body = buf.subarray(2)
  if (enc === 'utf16be' && buf.subarray(0, 2).equals(BOM_UTF16BE)) body = buf.subarray(2)
  if (enc === 'utf8' || enc === 'utf8bom') return body.toString('utf8')
  return iconv.decode(body, ICONV[enc])
}

/**
 * Текст → байты в исходной кодировке. BOM пишется для utf8bom и для UTF-16, если он был в файле.
 */
export function encode(text: string, enc: Encoding, utf16Bom = true): Buffer {
  if (enc === 'utf8') return Buffer.from(text, 'utf8')
  if (enc === 'utf8bom') return Buffer.concat([BOM_UTF8, Buffer.from(text, 'utf8')])
  const body = iconv.encode(text, ICONV[enc])
  if (enc === 'utf16le' && utf16Bom) return Buffer.concat([BOM_UTF16LE, body])
  if (enc === 'utf16be' && utf16Bom) return Buffer.concat([BOM_UTF16BE, body])
  return body
}

export function isEncoding(v: string): v is Encoding {
  return v in ICONV
}

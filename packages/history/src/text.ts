import { redactSecrets } from '@efpat/shared'
import { stemmer as stemRu } from '@orama/stemmers/russian'
import { stemmer as stemEn } from '@orama/stemmers/english'

/**
 * Текст для индекса: чистка мусора, маскирование секретов и почты, нормализация регистра и «ё»,
 * основы слов. Нормализация сохраняет длину строки символ в символ — по смещениям в нормализованном
 * тексте подсвечиваются совпадения в исходном.
 */

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g
const DATA_URI = /data:[a-z]+\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]{40,}/gi
const BASE64 = /[A-Za-z0-9+/]{160,}={0,2}/g
const EMAIL = /\b([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g

/** Убирает управляющие символы, ANSI-последовательности и base64, маскирует ключи и адреса почты. */
export function cleanText(s: string): string {
  return redactSecrets(
    s.replace(ANSI, '').replace(CONTROL, '').replace(DATA_URI, '[data-uri]').replace(BASE64, '[base64]'),
  ).replace(EMAIL, '$1***@$2')
}

/** Начало и конец длинного текста; признак обрезки — во втором значении. */
export function clip(s: string, head: number, tail = 0): [string, boolean] {
  if (s.length <= head + tail) return [s, false]
  return [tail ? `${s.slice(0, head)}\n…\n${s.slice(-tail)}` : `${s.slice(0, head)}…`, true]
}

/** Нижний регистр и ё→е, длина строки не меняется. */
export function normalize(s: string): string {
  const lower = s.toLowerCase()
  if (lower.length === s.length) return lower.replace(/ё/g, 'е') // i18n-ignore нормализация
  // редкие символы, у которых нижний регистр длиннее (İ): по символу
  let out = ''
  for (const ch of s) {
    const l = ch.toLowerCase()
    out += l.length === ch.length ? l : ch
  }
  return out.replace(/ё/g, 'е') // i18n-ignore нормализация
}

export const WORD = /[\p{L}\p{N}_]+/gu
const CYR = /^[а-яе]+$/ // i18n-ignore
const LAT = /^[a-z]+$/

const cache = new Map<string, string>()

/** Основа слова (русская или английская); для чисел и смешанных слов — само слово. */
export function stem(word: string): string {
  const w = normalize(word)
  if (w.length < 3) return w
  const hit = cache.get(w)
  if (hit !== undefined) return hit
  const s = CYR.test(w) ? stemRu(w) : LAT.test(w) ? stemEn(w) : w
  if (cache.size > 300_000) cache.clear()
  cache.set(w, s)
  return s
}

/** Основы слов текста для столбца stems: каждая основа один раз. */
export function stems(text: string): string {
  const out = new Set<string>()
  for (const m of normalize(text).matchAll(WORD)) {
    if (m[0].length >= 3) out.add(stem(m[0]))
    if (out.size > 4000) break
  }
  return [...out].join(' ')
}

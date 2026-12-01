import type { Leaf, Snippet } from '@efpat/shared/history'

export type { Snippet }
import { normalize, stem, WORD } from './text'

/**
 * Сниппет с подсветкой: те же правила совпадения, что у полнотекстового поиска (префикс, основа слова,
 * фраза, подстрока). Нормализация сохраняет длину, поэтому смещения в нормализованном тексте верны
 * и для исходного.
 */
export function makeSnippet(body: string, leaves: Leaf[], width = 240, opts: { wholeWords?: boolean } = {}): Snippet {
  const norm = normalize(body)
  const ranges: [number, number][] = []
  const words = leaves.filter((l) => l.t === 'word' || l.t === 'prefix' || l.t === 'cmd')
  if (words.length) {
    const targets = words.map((l) => {
      const v = (l.v.match(WORD) ?? [l.v]).at(-1)!
      return { v, s: l.t === 'word' && !opts.wholeWords && v.length > 2 ? stem(v) : null, exact: l.t === 'word' && (opts.wholeWords || v.length <= 2) }
    })
    for (const m of norm.matchAll(WORD)) {
      const tok = m[0]
      for (const t of targets) {
        const hit = t.exact ? tok === t.v : tok.startsWith(t.v) || (t.s !== null && (tok.startsWith(t.s) || stem(tok) === t.s))
        if (hit) {
          ranges.push([m.index!, m.index! + tok.length])
          break
        }
      }
    }
  }
  for (const l of leaves) {
    if (l.t === 'sub') {
      for (let i = norm.indexOf(l.v); i >= 0 && ranges.length < 200; i = norm.indexOf(l.v, i + l.v.length)) ranges.push([i, i + l.v.length])
    } else if (l.t === 'phrase') {
      const toks = l.v.match(WORD)
      if (!toks?.length) continue
      const re = new RegExp(toks.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^\\p{L}\\p{N}_]+'), 'gu')
      for (const m of norm.matchAll(re)) ranges.push([m.index!, m.index! + m[0].length])
    }
  }
  ranges.sort((a, b) => a[0] - b[0])
  // окно с наибольшим числом совпадений
  let start = 0
  if (ranges.length && body.length > width) {
    let best = 0
    let bestStart = ranges[0]![0]
    for (let i = 0, j = 0; i < ranges.length; i++) {
      while (j < ranges.length && ranges[j]![1] - ranges[i]![0] <= width - 40) j++
      if (j - i > best) {
        best = j - i
        bestStart = ranges[i]![0]
      }
    }
    start = Math.max(0, bestStart - 40)
    // к началу слова
    const ws = body.lastIndexOf(' ', start)
    if (ws >= 0 && start - ws < 20) start = ws + 1
  }
  const end = Math.min(body.length, start + width)
  // переводы строк и табуляции — пробелами, длина та же
  const text = body.slice(start, end).replace(/\s/g, ' ')
  return {
    text,
    ranges: ranges.filter(([a, b]) => a >= start && b <= end).map(([a, b]) => [a - start, b - start] as [number, number]),
    pre: start > 0,
    post: end < body.length,
  }
}

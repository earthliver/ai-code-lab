import MarkdownIt from 'markdown-it'

// Выгрузка транскрипта в .md (F6): в чате ответ модели рендерится без HTML, а файл .md — с HTML,
// так что «<dialog open>» из ответа при открытии выгрузки стал бы разметкой. Начала тегов вне кода
// заменяем на &lt; — заголовки, списки и прочий markdown остаются как есть.

// разбор как у просмотра .md (render.ts); плагины там структуру блоков не меняют.
// Без html markdown-it видит текст так же, как после экранирования: по нему ищем блоки кода и абзацы
const asText = new MarkdownIt({ html: false, linkify: true })
const asHtml = new MarkdownIt({ html: true, linkify: true })

/** «<», с которого markdown-it начинает HTML: тег, закрывающий тег, комментарий, `<!`, `<?`. */
const TAG_START = /<(?=[A-Za-z/!?])/g
const TAG_NEXT = /[A-Za-z/!?]/
/** Автоссылка `<https://…>` — ссылка, а не HTML: оставляем (как в markdown-it). */
const AUTOLINK = /<[A-Za-z][A-Za-z0-9+.-]{1,31}:[^<>\x00-\x20]*>/y
/** ASCII-пунктуация: после «\» — обычный символ (CommonMark). */
const PUNCT = /[!-/:-@[-`{-~]/

function hasRawHtml(src: string): boolean {
  return asHtml.parse(src, {}).some((t) => t.type === 'html_block' || !!t.children?.some((c) => c.type === 'html_inline'))
}

/** Начала тегов в куске → &lt;. С `spans` содержимое `кода` не трогается (обратные кавычки — по CommonMark). */
function escapeChunk(s: string, spans: boolean): string {
  // серии обратных кавычек по длине: закрывающая — следующая серия той же длины
  const runs = new Map<number, { at: number[]; i: number }>()
  if (spans) {
    for (const m of s.matchAll(/`+/g)) {
      const r = runs.get(m[0].length) ?? { at: [], i: 0 }
      r.at.push(m.index)
      runs.set(m[0].length, r)
    }
  }
  const closer = (from: number, n: number): number => {
    const r = runs.get(n)
    if (!r) return -1
    while (r.i < r.at.length && r.at[r.i]! < from) r.i++
    return r.i < r.at.length ? r.at[r.i]! : -1
  }
  let out = ''
  let last = 0
  for (let i = 0; i < s.length; ) {
    const c = s[i]
    if (c === '\\' && PUNCT.test(s[i + 1] ?? '')) i += 2
    else if (c === '`' && spans) {
      let n = 1
      while (s[i + n] === '`') n++
      const end = closer(i + n, n)
      i = end < 0 ? i + n : end + n
    } else if (c === '<' && TAG_NEXT.test(s[i + 1] ?? '')) {
      AUTOLINK.lastIndex = i
      if (AUTOLINK.test(s)) {
        i = AUTOLINK.lastIndex
        continue
      }
      out += s.slice(last, i) + '&lt;'
      last = ++i
    } else i++
  }
  return out + s.slice(last)
}

/**
 * Сырой HTML в markdown → текст: «<» перед тегом вне блоков кода и `кода` становится «&lt;».
 * Результат проверяется тем же markdown-it; если HTML всё же остался (хитрая разметка, где кавычка кода
 * оказалась в ссылке и т. п.), экранируется и внутри `кода`, а в крайнем случае — везде.
 */
export function escapeRawHtml(src: string): string {
  if (!/<[A-Za-z/!?]/.test(src)) return src
  // строки и переводы строк между ними (markdown-it считает строки так же)
  const parts = src.split(/(\r\n?|\n)/)
  const lines = (parts.length + 1) / 2
  const code = new Uint8Array(lines)
  // абзац, заголовок или строка таблицы: первая строка → строка после последней
  const block = new Int32Array(lines)
  for (const t of asText.parse(src, {})) {
    if (!t.map) continue
    const [from, to] = t.map
    if (t.type === 'fence' || t.type === 'code_block') code.fill(1, from, to)
    else if (t.type === 'inline' || t.type === 'tr_open') block[from] = Math.max(block[from]!, to)
  }
  const build = (spans: boolean): string => {
    let out = ''
    for (let l = 0; l < lines; ) {
      // `код` не выходит за абзац: ищем его внутри блока целиком, остальные строки — по одной
      const end = !code[l] && spans && block[l]! > l + 1 ? block[l]! : l + 1
      const chunk = end === l + 1 ? parts[2 * l]! : parts.slice(2 * l, 2 * end - 1).join('')
      out += (code[l] ? chunk : escapeChunk(chunk, spans && block[l]! > l)) + (parts[2 * end - 1] ?? '')
      l = end
    }
    return out
  }
  for (const spans of [true, false]) {
    const out = build(spans)
    if (!hasRawHtml(out)) return out
  }
  return src.replace(TAG_START, '&lt;')
}

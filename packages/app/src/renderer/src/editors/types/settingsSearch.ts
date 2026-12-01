// Поиск по вкладке «Настройки»: слова запроса — через «и», регистр не важен, «ё» равно «е». Чистые функции;
// что именно прятать и подсвечивать, решают блоки в settingsParts.tsx.

// i18n-ignore — буквы для сравнения, а не текст интерфейса
const norm = (s: string): string => s.toLowerCase().replace(/ё/g, 'е')

/** Слова запроса; пустой список — поиска нет. */
/** Подписи настроек короткие: длиннее запрос не найдёт ничего, а вставленный мегабайт текста подвесил бы окно. */
const MAX_QUERY = 200
const MAX_WORDS = 10

export function searchWords(query: string): string[] {
  return norm(query.slice(0, MAX_QUERY)).split(/\s+/).filter(Boolean).slice(0, MAX_WORDS)
}

/** Все слова запроса есть в тексте (части текста — подпись, пояснение — считаются одним целым). */
export function matches(words: readonly string[], ...texts: (string | undefined)[]): boolean {
  if (!words.length) return false
  const hay = norm(texts.filter(Boolean).join(' '))
  return words.every((w) => hay.includes(w))
}

export interface MarkPart {
  text: string
  hit: boolean
}

/** Текст кусками для подсветки: найденные слова помечены, пересекающиеся совпадения слиты. */
export function markParts(text: string, words: readonly string[]): MarkPart[] {
  const hay = norm(text)
  // редкая буква меняет длину при смене регистра — тогда места совпадений не сошлись бы с исходным текстом
  if (!words.length || !text || hay.length !== text.length) return [{ text, hit: false }]
  const on = new Array<boolean>(text.length).fill(false)
  for (const w of words) for (let i = hay.indexOf(w); i >= 0; i = hay.indexOf(w, i + 1)) on.fill(true, i, i + w.length)
  const parts: MarkPart[] = []
  for (let i = 0; i < text.length; ) {
    let j = i + 1
    while (j < text.length && on[j] === on[i]) j++
    parts.push({ text: text.slice(i, j), hit: on[i]! })
    i = j
  }
  return parts
}

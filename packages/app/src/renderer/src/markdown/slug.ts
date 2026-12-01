/** Якорь заголовка: строчные буквы (кириллица сохраняется), пробелы → дефисы. Без DOM — его проверяют и тесты справки. */
export function slugify(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-')
}

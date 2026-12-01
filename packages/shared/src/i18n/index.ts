/**
 * Язык интерфейса. Ключ строки — сам русский текст: `t('Новый чат')`; английский — из словаря `./en`
 * (нет перевода — русский как есть). Подстановки — `{имя}`: `t('Сессии · {n}', { n })`. Слово при числе —
 * `tp(n, 'запрос|запроса|запросов')` (в словаре: `'request|requests'`).
 *
 * Язык известен процессу при старте и не меняется на ходу (смена — перезапуск приложения):
 * окно — из адреса страницы (`index.html?lang=en`, ставит main), main и утилиты — из `EFPAT_LANG`
 * (main выставляет его из настроек до загрузки остального кода — `main/lang-env.ts`). Поэтому строки
 * на уровне модуля (каталоги, меню) тоже на нужном языке.
 */
import EN from './en'

export type Lang = 'ru' | 'en'

// названия языков — каждое на своём языке
export const LANGS: Record<Lang, string> = { ru: 'Русский', en: 'English' } // i18n-ignore

function detect(): Lang {
  const g = globalThis as { process?: { env?: Record<string, string | undefined> }; location?: { search?: string } }
  const fromEnv = g.process?.env?.EFPAT_LANG
  const fromUrl = g.location?.search ? new URLSearchParams(g.location.search).get('lang') : null
  return (fromEnv ?? fromUrl) === 'en' ? 'en' : 'ru'
}

let current: Lang = detect()

export function lang(): Lang {
  return current
}

/** Для тестов и main до первого окна; в остальном язык задаётся при старте процесса. */
export function setLang(l: Lang): void {
  current = l
}

/** Локаль для дат и чисел (toLocaleString). */
export function locale(): string {
  return current === 'en' ? 'en-GB' : 'ru-RU'
}

function fill(s: string, vars?: Record<string, string | number>): string {
  return vars ? s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m)) : s
}

/** Строка интерфейса на текущем языке. */
export function t(ru: string, vars?: Record<string, string | number>): string {
  return fill(current === 'en' ? (EN[ru] ?? ru) : ru, vars)
}

/** Слово при числе n: формы через «|» — по-русски 1 / 2–4 / 5+, по-английски (из словаря) 1 / прочие. */
export function tp(n: number, forms: string, vars?: Record<string, string | number>): string {
  if (current === 'en') {
    const [one, many] = (EN[forms] ?? forms).split('|')
    return fill(Math.abs(n) === 1 ? one! : (many ?? one!), { n, ...vars })
  }
  const [one, few, many] = forms.split('|')
  const a = Math.abs(n) % 100
  const b = a % 10
  const w = a > 10 && a < 20 ? many : b > 1 && b < 5 ? few : b === 1 ? one : many
  return fill(w ?? one!, { n, ...vars })
}

/** Есть ли перевод (тест полноты словаря). */
export function hasTranslation(ru: string): boolean {
  return ru in EN
}

export { EN as EN_DICTIONARY }

// Руководство и «Что нового»: чистые функции над Markdown (без Vite и окна — их проверяет help.test.ts).

export type HelpDocId = 'guide' | 'whats-new'

/** Главы руководства, на которые ведут кнопки окна: якорь заголовка в guide.ru.md и guide.en.md (help.test.ts). */
export const GUIDE_CHAPTERS = {
  vpn: { ru: 'только-с-vpn', en: 'vpn-only' }, // i18n-ignore: якоря заголовков руководства
} as const
export type GuideChapter = keyof typeof GUIDE_CHAPTERS

/**
 * Блоки для одной сборки: `<!-- personal -->…<!-- /personal -->` — только личная, `<!-- handoff -->…<!-- /handoff -->` —
 * только сборка для коллег. Остальные комментарии убираются: Markdown рендерится без HTML, иначе они стали бы текстом.
 * На GitLab комментарии не видны, и файл читается целиком.
 */
export function editionFilter(md: string, handoff: boolean): string {
  const drop = handoff ? 'personal' : 'handoff'
  const keep = handoff ? 'handoff' : 'personal'
  return md
    .replace(new RegExp(`<!--\\s*${drop}\\s*-->[\\s\\S]*?<!--\\s*/${drop}\\s*-->\\n?`, 'g'), '')
    .replace(new RegExp(`<!--\\s*/?${keep}\\s*-->\\n?`, 'g'), '')
    .replace(/<!--[\s\S]*?-->\n?/g, '')
}

export type HelpLink =
  | { kind: 'anchor'; anchor: string }
  | { kind: 'doc'; doc: HelpDocId; anchor?: string }
  | { kind: 'external'; url: string }

/**
 * Куда ведёт ссылка документа: якорь этой страницы, другой документ справки (`guide.ru.md#якорь` — так она работает и
 * на GitLab), https наружу. Остальное (файлы, mailto, javascript:) — никуда.
 */
export function linkTarget(href: string): HelpLink | null {
  const decode = (s: string) => {
    try {
      return decodeURIComponent(s)
    } catch {
      return s
    }
  }
  if (href.startsWith('#')) return href.length > 1 ? { kind: 'anchor', anchor: decode(href.slice(1)) } : null
  const doc = /^(?:\.\/)?(guide|whats-new)\.(?:ru|en)\.md(?:#(.*))?$/.exec(href)
  if (doc) return { kind: 'doc', doc: doc[1] as HelpDocId, anchor: doc[2] ? decode(doc[2]) : undefined }
  if (/^https:\/\//i.test(href)) return { kind: 'external', url: href }
  return null
}

/** Ключ картинки в `import.meta.glob('./img/…')` по ссылке из Markdown (`img/ru/chat.png`). */
export function imageKey(src: string): string | null {
  const m = /^(?:\.\/)?(img\/(?:ru|en)\/[\w.-]+\.(?:png|jpg))$/.exec(src)
  return m ? `./${m[1]}` : null
}

/** Метка версии, как в именах релизов: 1.0.1 → 1.0.1, 0.9.5-b → 0.9.5b. */
export function versionLabel(version: string): string {
  return version.replace(/-b$/, 'b')
}

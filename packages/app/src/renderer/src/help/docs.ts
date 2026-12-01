// Тексты справки из сборки: Markdown на языке окна и снимки экрана к нему (help/public/img/<язык>/). Сети не нужно.
// Публичная сборка берёт свою справку из help/public — исходные help/*.md общего репо в неё не входят.
import { create } from 'zustand'
import { lang } from '@efpat/shared/i18n'
import { openEditor } from '../editors/registry'
import { editionFilter, GUIDE_CHAPTERS, imageKey, type GuideChapter, type HelpDocId } from './source'
import guideRu from './public/guide.ru.md?raw'
import guideEn from './public/guide.en.md?raw'
import whatsNewRu from './public/whats-new.ru.md?raw'
import whatsNewEn from './public/whats-new.en.md?raw'

const SOURCES: Record<HelpDocId, { ru: string; en: string }> = {
  guide: { ru: guideRu, en: guideEn },
  'whats-new': { ru: whatsNewRu, en: whatsNewEn },
}

// снимки снимает e2e/guide-shots.ts; в сборку попадают только те, на которые есть ссылки
const IMAGES = import.meta.glob('./public/img/*/*.{png,jpg}', { eager: true, query: '?url', import: 'default' }) as Record<string, string>

/** Markdown документа для этого окна: язык интерфейса и блоки своей сборки. */
export function helpMarkdown(doc: HelpDocId): string {
  // сборка одна: блоки «personal» остаются, блоки сборки для коллег убираются
  return editionFilter(SOURCES[doc][lang()], false)
}

/** Адрес картинки из сборки по ссылке в Markdown; чужие пути — null (картинка не показывается). */
export function helpImage(src: string): string | null {
  const key = imageKey(src)
  return key ? (IMAGES[`./public/${key.slice(2)}`] ?? null) : null
}

/** Куда прокрутить открытую вкладку справки: меняется при каждом переходе, даже на тот же якорь. */
interface HelpNav {
  target: { doc: HelpDocId; anchor?: string; seq: number } | null
  go: (doc: HelpDocId, anchor?: string) => void
}

export const useHelpNav = create<HelpNav>((set, get) => ({
  target: null,
  go: (doc, anchor) => set({ target: { doc, anchor, seq: (get().target?.seq ?? 0) + 1 } }),
}))

/** Глава руководства (GUIDE_CHAPTERS) на языке окна. */
export function openGuide(chapter: GuideChapter): void {
  openHelp('guide', GUIDE_CHAPTERS[chapter][lang()])
}

/** Открыть руководство или «Что нового» (на главе `anchor`, если задана). */
export function openHelp(doc: HelpDocId, anchor?: string): void {
  useHelpNav.getState().go(doc, anchor)
  openEditor(doc, {})
}

// Источники выделения по вкладкам: редактор Monaco, просмотр Markdown, правая сторона диффа, лента чата и транскрипта.
// Команда «Спросить ИИ о выделенном» берёт выделение активной вкладки.
import { getDockApi } from '../editors/registry'
import type { AnySelection } from './prompt'

const sources = new Map<string, () => AnySelection | null>()

/** Вкладка `panelId` отдаёт своё выделение (null — ничего не выделено). Возвращает отписку. */
export function registerSelectionSource(panelId: string, get: () => AnySelection | null): () => void {
  sources.set(panelId, get)
  return () => {
    if (sources.get(panelId) === get) sources.delete(panelId)
  }
}

/** Выделение активной вкладки; пустое и из пробелов — null. */
export function activeSelection(): AnySelection | null {
  const id = getDockApi()?.activePanel?.id
  const s = id ? sources.get(id)?.() : null
  return s && s.text.trim() ? s : null
}

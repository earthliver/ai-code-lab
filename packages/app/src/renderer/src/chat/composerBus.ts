import { getDockApi, getEditorType, type PanelMeta } from '../editors/registry'

/**
 * Вставка текста в поле ввода чата из другой вкладки (карточка Jira, замечания ревью MR): вкладка чата подписывается
 * по своему chatId, вставка делает её активной. false — чата с полем ввода нет (вкладку закрыли).
 */
const listeners = new Map<string, (text: string) => void>()

export function onComposerInsert(chatId: string, l: (text: string) => void): () => void {
  listeners.set(chatId, l)
  return () => {
    if (listeners.get(chatId) === l) listeners.delete(chatId)
  }
}

export function insertIntoComposer(chatId: string, text: string): boolean {
  const l = listeners.get(chatId)
  if (!l) return false
  getDockApi()
    ?.panels.find((p) => {
      const type = (p.params as PanelMeta | undefined)?.__type
      return !!type && getEditorType(type)?.chatOf?.(p.params as never) === chatId
    })
    ?.api.setActive()
  l(text)
  return true
}

/** Открытые вкладки чатов с полем ввода (для выбора «В какой чат»). */
export function composerChats(): string[] {
  return [...listeners.keys()]
}

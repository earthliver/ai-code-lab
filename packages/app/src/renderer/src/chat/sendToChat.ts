import { t } from '@efpat/shared/i18n'
import { getDockApi, getEditorType, type PanelMeta } from '../editors/registry'
import { notify } from '../state/notify'
import { useQuickInput } from '../workbench/quickStore'
import { composerChats, insertIntoComposer } from './composerBus'

/** Заголовок вкладки чата по его chatId. */
function chatTitle(chatId: string): string {
  const p = getDockApi()?.panels.find((x) => {
    const type = (x.params as PanelMeta | undefined)?.__type
    return !!type && getEditorType(type)?.chatOf?.(x.params as never) === chatId
  })
  return p?.title ?? t('Чат')
}

/**
 * Текст — в поле ввода открытого чата: один чат — сразу в него, несколько — выбор, ни одного — в буфер обмена.
 */
export function sendTextToChat(text: string): void {
  const chats = composerChats()
  if (!chats.length) {
    void navigator.clipboard.writeText(text)
    notify('info', t('Открытых чатов нет — текст скопирован в буфер обмена'))
    return
  }
  if (chats.length === 1) {
    insertIntoComposer(chats[0]!, text)
    return
  }
  useQuickInput.getState().showPick({
    placeholder: t('В какой чат отправить?'),
    items: chats.map((id) => ({ id, label: chatTitle(id), icon: 'comment-discussion', run: () => void insertIntoComposer(id, text) })),
  })
}

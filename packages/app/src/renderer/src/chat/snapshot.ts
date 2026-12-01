import type { TranscriptItem } from '@efpat/shared/agent'
import type { TranscriptView } from '@efpat/shared/history'
import { getChat } from './store'

/**
 * Прошлая переписка сессии, которую продолжает чат: снимок индекса + граница в ленте чата. Ответы чата пишутся в тот
 * же журнал, и индекс через секунду-другую показал бы их второй раз — поэтому снимок не перечитывается, а новое
 * берётся из ленты начиная с offset (длина ленты в момент снимка). По chatId: вкладку перетаскивают, окно
 * перезагружают — лента в хранилище чатов живёт дальше. Снимок делается после openChat: после перезагрузки окна движок
 * отдаёт прошлые события заново, и они должны оказаться до границы. После перезапуска приложения — заново
 * (в индексе к тому времени уже всё, лента пуста).
 * Пользуются транскрипт с полем ввода (editors/history/TranscriptChat.tsx) и вкладка чата, продолжающая сессию.
 */
const frozen = new Map<string, { view: TranscriptView; offset: number }>()

export function frozenView(chatId: string): TranscriptView | undefined {
  return frozen.get(chatId)?.view
}

export function freezeView(chatId: string, view: TranscriptView): void {
  if (!frozen.has(chatId)) frozen.set(chatId, { view, offset: getChat(chatId).builder.items.length })
}

/**
 * Снимок пуст, а в ленте чата с тех пор ничего не прибавилось: при запуске приложения индекс ещё не дочитал журнал
 * сессии. Такой снимок можно взять заново — граница ленты не сдвинулась.
 */
export function emptySnapshot(chatId: string): boolean {
  const f = frozen.get(chatId)
  return !!f && f.view.items.length === 0 && getChat(chatId).builder.items.length === f.offset
}

export function dropFrozen(chatId: string): void {
  frozen.delete(chatId)
}

/** Элементы ленты чата после снимка + ждущие ответа карточки (разрешение, вопрос, план) — их видно всегда. */
export function itemsAfterSnapshot(chatId: string): TranscriptItem[] {
  const offset = frozen.get(chatId)?.offset ?? 0
  const items = getChat(chatId).builder.items
  return offset ? items.filter((it, i) => i >= offset || (it.kind === 'interaction' && it.state === 'pending')) : items
}

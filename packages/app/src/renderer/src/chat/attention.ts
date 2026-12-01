import { useCallback, useSyncExternalStore } from 'react'
import type { TranscriptItem } from '@efpat/shared/agent'
import { t } from '@efpat/shared/i18n'
import { chatIds, getChat, subscribeChat, useChats, type ChatState } from './store'
import { invoke, onEvent } from '../ipc'
import { getDockApi, getEditorType, type PanelMeta } from '../editors/registry'
import { toolTitle } from './toolInfo'

/**
 * Чат ждёт пользователя: ответа на запрос агента, взгляда на ошибку, которой ещё не видели, или на ответ агента,
 * пришедший, пока вкладку не видели (`done` — «ответил, не прочитано»).
 */
export interface ChatAttention {
  kind: 'action' | 'error' | 'done'
  /** что именно ждёт — подсказка на вкладке */
  text: string
  /** по нему ошибка или ответ отмечаются увиденными */
  key: string
}

type Interaction = Extract<TranscriptItem, { kind: 'interaction' }>

function actionText(it: Interaction | undefined): string {
  const r = it?.request
  if (r?.kind === 'permission') return r.title ?? t('Разрешить: {tool}?', { tool: toolTitle(r.toolName) })
  if (r?.kind === 'plan') return t('План готов — одобрить?')
  const q = r?.kind === 'question' ? r.questions[0]?.question : undefined
  return q ? t('Агент спрашивает: {question}', { question: q }) : t('Ждёт вашего ответа')
}

export function chatAttention(c: ChatState): ChatAttention | null {
  const b = c.builder
  if (c.error) {
    const key = `open:${c.error}`
    return c.seenError === key ? null : { kind: 'error', text: c.error, key }
  }
  let pending: Interaction | undefined
  for (let i = b.items.length - 1; i >= 0 && !pending; i--) {
    const it = b.items[i]!
    if (it.kind === 'interaction' && it.state === 'pending') pending = it
  }
  if (pending || b.state === 'requires_action') return { kind: 'action', text: actionText(pending), key: pending?.id ?? 'state' }
  // ход закончился ошибкой (лимиты, вход, сеть…); пока агент работает, он ещё может повторить сам
  if (b.state === 'running') return null
  for (let i = b.items.length - 1; i >= 0; i--) {
    const it = b.items[i]!
    if (it.kind === 'turn' || it.kind === 'notice' || it.kind === 'compacted') continue
    if (it.kind !== 'error') break
    if (c.seenError === it.id) return null
    return { kind: 'error', text: it.message, key: it.id }
  }
  // ход закончился, пока вкладку не видели (отмечает store только по живым событиям, не по истории)
  if (c.unread) return { kind: 'done', text: t('Агент ответил — вы ещё не смотрели'), key: c.unread }
  return null
}

const cache = new WeakMap<ChatState, { stamp: string; value: ChatAttention | null }>()

/** chatAttention с кэшем по версии ленты: вкладки, список чатов и наблюдатель спрашивают на каждой перерисовке. */
export function attentionOf(c: ChatState): ChatAttention | null {
  const stamp = `${c.builder.version}|${c.error ?? ''}|${c.seenError ?? ''}|${c.unread ?? ''}`
  const hit = cache.get(c)
  if (hit?.stamp === stamp) return hit.value
  const value = chatAttention(c)
  cache.set(c, { stamp, value })
  return value
}

/** «Требуется внимание» чата для вкладки; без чата — null. */
export function useChatAttention(chatId: string | undefined): ChatAttention | null {
  return useSyncExternalStore(
    useCallback((cb) => (chatId ? subscribeChat(chatId, cb) : () => undefined), [chatId]),
    () => (chatId ? attentionOf(getChat(chatId)) : null),
  )
}

/** Вкладка чата (сама вкладка чата или транскрипт, где его продолжают) — по реестру типов вкладок. */
function chatPanel(chatId: string) {
  return getDockApi()?.panels.find((p) => {
    const type = (p.params as PanelMeta | undefined)?.__type
    return !!type && getEditorType(type)?.chatOf?.(p.params as never) === chatId
  })
}

/**
 * Новое «требуется внимание» в любом открытом чате, а окно в фоне — кнопка окна мигает на панели задач,
 * пока в окно не вернутся (гасит main по фокусу). Если агент ждёт разрешения, ответа на вопрос или одобрения плана,
 * ещё и уведомление Windows: его видно, даже когда окно свёрнуто; щелчок по нему открывает вкладку этого чата
 * (событие `chat.reveal`). Ошибки уведомлением не приходят — только миганием. «Ответил, не прочитано» (`done`) не мигает
 * и не уведомляет: это отметка в окне, а не просьба. Вызывается один раз при запуске оболочки.
 */
export function watchAttention(): void {
  const last = new Map<string, string>()
  useChats.subscribe(() => {
    const ids = chatIds()
    let fresh = false
    const asks: { chatId: string; text: string }[] = []
    for (const id of ids) {
      const a = attentionOf(getChat(id))
      const key = a ? `${a.kind}:${a.key}` : ''
      if (key && key !== last.get(id) && a?.kind !== 'done') {
        fresh = true
        if (a?.kind === 'action') asks.push({ chatId: id, text: a.text })
      }
      last.set(id, key)
    }
    for (const id of [...last.keys()]) if (!ids.includes(id)) last.delete(id)
    if (!fresh || document.hasFocus()) return
    void invoke('window.flash', { on: true }).catch(() => undefined)
    for (const ask of asks) {
      const title = chatPanel(ask.chatId)?.title
      void invoke('window.attention', {
        chatId: ask.chatId,
        title: title ? t('Чат «{title}» ждёт вас', { title }).slice(0, 300) : t('Чат ждёт вас'),
        body: ask.text.slice(0, 1000),
      }).catch(() => undefined)
    }
  })
  onEvent('chat.reveal', ({ chatId }) => chatPanel(chatId)?.api.setActive())
}

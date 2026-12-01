import { MAIN_CLAUDE_ID } from '@efpat/shared/accounts'
import type { ProviderKind } from '@efpat/shared/agent'
import { locale, t } from '@efpat/shared/i18n'
import { currentLimits } from '../engine/client'
import { useApp } from '../state/app'
import { confirm } from '../workbench/Dialogs'
import { getChat } from './store'
import { budgetAsk } from './budgetRule'

/** Подтверждённое в этом запуске: окна лимитов (до их сброса) и ступени стоимости чатов. */
const confirmed = new Set<string>()

const money = (usd: number) => `$${usd.toFixed(2)}`

/**
 * Перед отправкой сообщения агенту или модели: лимит подписки (5ч или 7д) или стоимость чата по ключу API дошли до
 * порога из настроек («Чат») — спросить. false — не отправлять (набранное остаётся в поле ввода). Без chatId — чата
 * ещё нет (первое сообщение под транскриптом): стоимость — ноль.
 */
export async function confirmBudget(chat: { chatId?: string; provider: ProviderKind; accountId?: string }): Promise<boolean> {
  const s = useApp.getState().settings?.chat
  if (!s) return true
  const subscription = chat.provider === 'claude-subscription' && (!chat.accountId || chat.accountId === MAIN_CLAUDE_ID)
  const paid = chat.provider === 'anthropic-api' || chat.provider === 'openai-api'
  const ask = budgetAsk({
    chatId: chat.chatId ?? '',
    subscription,
    apiCost: paid ? ((chat.chatId ? getChat(chat.chatId).builder.costUsd : undefined) ?? 0) : undefined,
    limits: currentLimits(),
    limitPercent: s.confirmLimitPercent,
    costUsd: s.confirmCostUsd,
    now: Date.now(),
    confirmed,
  })
  if (!ask) return true
  const buttons = [
    { id: 'send', label: t('Отправить'), primary: true },
    { id: 'cancel', label: t('Отмена') },
  ]
  let answer: string
  if (ask.kind === 'limit') {
    const when = ask.resetsAt
      ? new Date(ask.resetsAt).toLocaleString(locale(), { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
      : '—'
    answer = await confirm(
      t('Лимит подписки почти исчерпан'),
      ask.window === '5h'
        ? t('Лимит подписки Claude за 5 часов заполнен на {percent}%, сброс {when}. Отправить сообщение?', { percent: ask.percent, when })
        : t('Лимит подписки Claude за 7 дней заполнен на {percent}%, сброс {when}. Отправить сообщение?', { percent: ask.percent, when }),
      buttons,
      'cancel',
      t('Порог — {n}% («Настройки» → «Чат»). До сброса этого окна приложение больше не спросит.', { n: s.confirmLimitPercent }),
    )
  } else {
    answer = await confirm(
      t('Чат по ключу API дорожает'),
      t('С открытия вкладки этот чат стоил {cost} по тарифам API — порог {threshold}. Отправить сообщение?', { cost: money(ask.cost), threshold: money(ask.threshold) }),
      buttons,
      'cancel',
      t('Деньги списываются с ключа. Следующий вопрос — на {next} («Настройки» → «Чат»).', { next: money(ask.threshold + s.confirmCostUsd) }),
    )
  }
  if (answer !== 'send') return false
  for (const key of ask.keys) confirmed.add(key)
  return true
}

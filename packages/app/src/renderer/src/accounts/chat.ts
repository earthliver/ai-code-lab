import { MAIN_CLAUDE_ID, PROVIDERS, accountUsable, defaultModelOf, type AccountInfo } from '@efpat/shared/accounts'
import { t } from '@efpat/shared/i18n'
import { openEditor } from '../editors/registry'
import type { ChatParams } from '../editors/chat/ChatEditor'
import { useApp } from '../state/app'
import { useQuickInput, type QuickItem } from '../workbench/quickStore'
import { registerCommands } from '../commands/registry'
import { useAccounts } from './store'
import { chatDefaults } from '../chat/defaults'
import { fsRoot } from '../files/paths'

function defaultCwd(): string {
  const st = useApp.getState()
  return st.workspace?.folders[0] ?? st.info?.paths.home ?? fsRoot()
}

/** Новый чат с выбранным аккаунтом (Claude Code, Kimi Code и Codex — агенты, остальные — чат без инструментов). */
export function newChatWith(a: AccountInfo, cwd = defaultCwd(), surface?: 'chat' | 'agent'): void {
  // умолчания рабочей области, иначе общие
  const s = chatDefaults()
  const agent = a.provider === 'claude-subscription' || a.provider === 'codex-chatgpt' || a.provider === 'kimi-code' || (a.provider === 'anthropic-api' && surface === 'agent' && !!a.agentMode)
  // у Codex нет «Планирования» — вместо него «Спрашивать»
  const mode = a.provider === 'codex-chatgpt' && s?.mode === 'plan' ? 'default' : s?.mode
  const efforts = PROVIDERS[a.provider].efforts
  const effort = !efforts.length ? undefined : s?.effort && efforts.includes(s.effort) ? s.effort : efforts.includes('high') ? 'high' : efforts[0]
  const params: ChatParams = {
    chatId: crypto.randomUUID(),
    provider: a.provider,
    accountId: a.id,
    surface: agent ? 'agent' : 'chat',
    cwd,
    // агент на ключе API получает полные имена моделей API; подписка — короткие (opus, sonnet)
    model: a.provider === 'claude-subscription' ? s?.model : defaultModelOf(a),
    effort,
    mode: agent ? mode : undefined,
  }
  openEditor('chat', params)
}

/**
 * Чем открывать «чат с Claude» — новый, продолжение и форк сессий Claude Code: основной вход Claude Code. Если он не
 * вошёл (проверка не прошла), а дополнительный аккаунт Claude вошёл — он (коллега без Claude Code входит только так).
 * Параметр quiet остался для вызовов, которым раньше нужна была подсказка про ключ.
 */
export function claudeChatTarget(_quiet = false): Pick<ChatParams, 'provider' | 'accountId' | 'surface' | 'model'> | null {
  const list = useAccounts.getState().list
  const main = list.find((a) => a.id === MAIN_CLAUDE_ID)
  if (main?.check && !main.check.ok) {
    const other = list.find((a) => a.provider === 'claude-subscription' && !a.builtin && a.signedIn)
    if (other) return { provider: 'claude-subscription', accountId: other.id, model: chatDefaults().model }
  }
  return { provider: 'claude-subscription', accountId: MAIN_CLAUDE_ID, model: chatDefaults().model }
}

/** Аккаунт для разовых запросов (✨ сообщение коммита): не нужен — работает вход Claude Code. */
export function oneShotAccountId(): string | undefined {
  return undefined
}

/** «Новый чат с…»: выбор аккаунта (недоступные — с причиной). */
export async function pickAccountForChat(cwd?: string): Promise<void> {
  if (!useAccounts.getState().loaded) await useAccounts.getState().load()
  const items: QuickItem[] = []
  for (const a of useAccounts.getState().list) {
    const why = accountUsable(a)
    items.push({
      id: a.id,
      label: a.label,
      icon: why ? 'circle-slash' : PROVIDERS[a.provider].icon,
      description: PROVIDERS[a.provider].title,
      detail: why ?? a.identity?.email,
      group: t('Аккаунты'),
      run: () => (why ? openEditor('accounts', {}) : newChatWith(a, cwd)),
    })
    if (!why && a.provider === 'anthropic-api' && a.agentMode)
      items.push({
        id: `${a.id}:agent`,
        label: t('{label} — агент Claude Code', { label: a.label }),
        icon: 'hubot',
        description: t('инструменты и разрешения, оплата по ключу'),
        group: t('Аккаунты'),
        run: () => newChatWith(a, cwd, 'agent'),
      })
  }
  items.push({ id: '+accounts', label: t('Аккаунты и подписки…'), icon: 'account', group: t('Ещё'), run: () => openEditor('accounts', {}) })
  useQuickInput.getState().showPick({ placeholder: t('С каким аккаунтом открыть чат?'), items })
}

export function registerAccountCommands(): () => void {
  return registerCommands([
    { id: 'accounts.open', title: t('Аккаунты и подписки'), category: t('Аккаунты'), run: () => openEditor('accounts', {}) },
    { id: 'chat.newWith', title: t('Новый чат с аккаунтом…'), category: t('Чат'), run: () => void pickAccountForChat() },
  ])
}

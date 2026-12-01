// Модуль «Строка лимитов»: справа в строке состояния — модель и контекст чата вкладки, его лимиты или стоимость и
// расход за день. Что показывать — info.ts (чистые функции, тест); здесь — данные, подписки и вклад в ядро.
import type { DockviewApi } from 'dockview-react'
import { MAIN_CLAUDE_ID } from '@efpat/shared/accounts'
import type { StatusLook } from '@efpat/shared/statusFormat'
import { locale, t } from '@efpat/shared/i18n'
import { defineModule } from '../registry'
import { useApp } from '../../state/app'
import { useStatus, type StatusItem } from '../../state/status'
import { executeCommand, getCommand, registerCommands } from '../../commands/registry'
import { getDockApi, type PanelMeta } from '../../editors/registry'
import { registerSettingsSection } from '../../editors/types/settingsSections'
import type { ChatParams } from '../../editors/chat/ChatEditor'
import { getChat, subscribeChat } from '../../chat/store'
import { loadSpend, onSpend } from '../../chat/spend'
import { lastDays, type SpendLog } from '../../chat/spendRule'
import { useAgent } from '../../agent/store'
import { useAccounts } from '../../accounts/store'
import { statusFor, type StatusTarget, type StatusText } from './info'
import { StatusLineSettings } from './Settings'

const MODEL_ID = 'agent.context'
const LIMITS_ID = 'chat.limits'
const SPEND_ID = 'chat.spend'

/** Чат вкладки: сам чат или транскрипт, в котором сессию продолжают. */
function chatOfPanel(params: unknown): ChatParams | null {
  const p = params as (PanelMeta & Record<string, unknown>) | undefined
  if (p?.__type === 'chat') return p as unknown as ChatParams
  if (p?.__type === 'transcript' && p.chat) return p.chat as ChatParams
  return null
}

/** Сведения о чате для строки. */
function targetOf(params: ChatParams): StatusTarget {
  const c = getChat(params.chatId)
  const b = c.builder
  const accountId = params.accountId ?? c.info?.accountId ?? (params.provider === 'claude-subscription' ? MAIN_CLAUDE_ID : undefined)
  const label = accountId ? useAccounts.getState().list.find((a) => a.id === accountId)?.label : undefined
  return {
    provider: params.provider,
    main: params.provider === 'claude-subscription' && accountId === MAIN_CLAUDE_ID,
    accountLabel: label ? t(label) : undefined,
    model: b.context?.model ?? b.session?.model ?? c.info?.model ?? params.model,
    effort: c.info?.effort ?? params.effort,
    title: params.title,
    context: b.context ? { used: b.context.usedTokens, window: b.context.maxTokens } : null,
    limits: b.limits,
    costUsd: b.costUsd,
  }
}

const usd = (n: number) => `$${n.toFixed(2)}`

function spendItem(log: SpendLog): StatusItem | null {
  const days = lastDays(log, Date.now(), 7)
  const today = days[0]!
  if (today.sub + today.api <= 0) return null
  const line = (d: { sub: number; api: number }) =>
    t('{total} (подписка ~{sub}, ключи {api})', { total: usd(d.sub + d.api), sub: usd(d.sub), api: usd(d.api) })
  const week = days.filter((d) => d.sub + d.api > 0).map((d) => `${new Date(`${d.day}T12:00:00`).toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short' })}: ${line(d)}`)
  return {
    id: SPEND_ID,
    alignment: 'right',
    priority: 880,
    icon: 'credit-card',
    text: t('сегодня {sum}', { sum: usd(today.sub + today.api) }),
    tooltip: [
      t('Расход в чатах приложения по тарифам API'),
      t('По подписке — оценка (не списывается), по ключам API — списывается с ключа.'),
      '',
      ...week,
      '',
      t('Сессии из терминала и VS Code не учитываются.'),
      t('Щелчок — статистика'),
    ]
      .filter((s, i, a) => s || (a[i - 1] && a[i + 1]))
      .join('\n'),
    command: 'statusLine.open',
  }
}

const asItem = (id: string, priority: number, x: StatusText, command: string, args?: unknown): StatusItem => ({
  id,
  alignment: 'right',
  priority,
  text: x.text,
  icon: x.icon,
  tooltip: x.tooltip,
  kind: x.kind,
  command,
  args,
})

function activate(): () => void {
  const status = useStatus.getState()
  const offs: (() => void)[] = []
  let panelId: string | null = null
  let chatUnsub: (() => void) | null = null
  let watched: string | null = null

  const target = (): ChatParams | null => {
    if (!panelId) return null
    const p = getDockApi()?.getPanel(panelId)
    return p ? chatOfPanel(p.params) : null
  }

  const render = () => {
    const params = target()
    const chatId = params?.chatId ?? null
    if (chatId !== watched) {
      chatUnsub?.()
      watched = chatId
      chatUnsub = chatId ? subscribeChat(chatId, render) : null
    }
    const tg = params ? targetOf(params) : null
    const { focus, data, limits } = useAgent.getState()
    // журнал сессии Claude — когда контекста нет в чате (транскрипт, сессия VS Code, ещё не ответивший чат)
    const ownJournal = data?.context && data.sessionId === focus?.sessionId && (!params || focus?.chatId === params.chatId)
    const journal = ownJournal ? { model: data!.context!.model, title: focus?.title ?? data!.title, used: data!.context!.usedTokens, window: data!.context!.windowTokens } : null
    const look = (useApp.getState().settings?.statusBar ?? {}) as Partial<StatusLook>
    const r = statusFor({ target: tg, journal, global: limits, look })
    const claudeMain = !tg || tg.main
    if (r.model) status.setItem(asItem(MODEL_ID, 800, r.model, claudeMain ? 'agent.show' : 'statusLine.open', tg?.provider))
    else status.removeItem(MODEL_ID)
    if (r.limits) status.setItem(asItem(LIMITS_ID, 900, r.limits, 'statusLine.open', tg?.provider))
    else status.removeItem(LIMITS_ID)
  }

  const renderSpend = (log: SpendLog) => {
    const item = spendItem(log)
    if (item) status.setItem(item)
    else status.removeItem(SPEND_ID)
  }

  // вкладка-чат: активная, а пока активна не она (файл, поиск) — последняя такая
  const follow = (api: DockviewApi) => {
    const pick = () => {
      const p = api.activePanel
      if (p && chatOfPanel(p.params)) panelId = p.id
      render()
    }
    const ds = [
      api.onDidActivePanelChange(pick),
      api.onDidRemovePanel((p) => {
        if (p.id === panelId) panelId = null
        render()
      }),
      // заголовок, модель и подключённый к транскрипту чат приходят параметрами вкладки
      api.onDidLayoutChange(() => render()),
    ]
    offs.push(() => ds.forEach((d) => d.dispose()))
    pick()
  }
  let waiting: number | undefined
  const attach = () => {
    const api = getDockApi()
    if (!api) return void (waiting = window.setTimeout(attach, 300))
    follow(api)
  }
  attach()

  offs.push(
    useAgent.subscribe((s, prev) => {
      if (s.data !== prev.data || s.focus !== prev.focus || s.limits !== prev.limits) render()
    }),
  )
  offs.push(
    useApp.subscribe((s, prev) => {
      if (s.settings?.statusBar !== prev.settings?.statusBar) render()
    }),
  )
  offs.push(useAccounts.subscribe(() => render()))
  offs.push(onSpend(renderSpend))
  renderSpend(loadSpend())
  // смена суток — пересчитать «сегодня»
  const daily = window.setInterval(() => renderSpend(loadSpend()), 10 * 60_000)
  offs.push(
    registerCommands([
      {
        id: 'statusLine.open',
        title: t('Статистика или обновить лимиты'),
        category: t('Строка лимитов'),
        // щелчок по строке: статистика (если модуль включён), иначе — запросить лимиты подписки сейчас
        run: (provider?: unknown) => (getCommand('stats.open') ? executeCommand('stats.open', provider ? { provider } : undefined) : executeCommand('limits.refresh')),
      },
    ]),
  )
  render()

  return () => {
    window.clearTimeout(waiting)
    window.clearInterval(daily)
    chatUnsub?.()
    for (const off of offs) off()
    for (const id of [MODEL_ID, LIMITS_ID, SPEND_ID]) status.removeItem(id)
  }
}

defineModule({
  id: 'statusLine',
  title: () => t('Строка лимитов'),
  description: () =>
    t('Справа внизу: модель и контекст чата вкладки, его лимиты — Claude 5 ч / 7 дней, Codex 5 ч / неделя, у ключей API и Grok — стоимость вкладки — и расход за день. Щелчок — статистика.'),
  icon: 'dashboard',
  settingsSection: 'statusBar',
  activate,
})

registerSettingsSection({ id: 'statusBar', after: 'modules', title: () => t('Строка состояния'), module: 'statusLine', Component: StatusLineSettings })

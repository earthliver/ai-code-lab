// Что показывает строка лимитов для вкладки — чистые функции (тест — info.test.ts). Данные собирает index.ts.
import type { LimitsSnapshot, ProviderKind } from '@efpat/shared/agent'
import { levelOf, pctUsed, prettyModel, renderStatusText, resetAt, type StatusLook } from '@efpat/shared/statusFormat'
import { locale, t } from '@efpat/shared/i18n'

/** Чат вкладки, по которому строка показывает сведения. */
export interface StatusTarget {
  provider: ProviderKind
  /** основной вход Claude (его лимиты — общие) */
  main: boolean
  accountLabel?: string
  model?: string
  effort?: string
  title?: string
  context?: { used: number; window: number } | null
  /** лимиты этого чата: Codex, доп. аккаунт Claude */
  limits?: LimitsSnapshot | null
  /** стоимость вкладки с открытия (по ключу — счёт, по подписке — оценка) */
  costUsd?: number
}

export interface StatusInput {
  /** вкладки-чата нет — сведения сессии Claude из журнала (транскрипт, VS Code, CLI) */
  target: StatusTarget | null
  journal?: { model?: string; title?: string; used: number; window: number } | null
  /** лимиты основного входа Claude */
  global: LimitsSnapshot | null
  look: Partial<StatusLook>
  now?: number
}

export interface StatusText {
  text: string
  icon?: string
  tooltip: string
  kind: 'normal' | 'warning' | 'error'
}

const pctOf = (u?: number) => (u === undefined ? '—' : `${Math.round(u * 100)}%`)
const usd = (n: number) => `$${n < 10 ? n.toFixed(2) : n.toFixed(1)}`
const worstPct = (l: LimitsSnapshot) => Math.round(Math.max(l.fiveHour?.utilization ?? 0, l.sevenDay?.utilization ?? 0) * 100)

function when(ms: number | undefined, now: number): string {
  return ms ? resetAt(ms, true, now) || new Date(ms).toLocaleString(locale(), { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' }) : '—'
}

/** Имя провайдера для строки. */
function providerName(p: ProviderKind): string {
  switch (p) {
    case 'codex-chatgpt':
      return 'Codex'
    case 'grok-subscription':
      return 'Grok'
    case 'kimi-code':
      return 'Kimi'
    case 'anthropic-api':
      return 'Claude API'
    case 'openai-api':
      return 'OpenAI API'
    case 'local-openai':
      return t('Локальная')
    default:
      return 'Claude'
  }
}

/** Claude по основному входу (или сессия из журнала): шаблон пользователя, как в Claude Status. */
function claudeModel(m: { model?: string; effort?: string; title?: string; used: number; window: number }, global: LimitsSnapshot | null, look: Partial<StatusLook>): StatusText {
  const pct = pctUsed(m.used, m.window)
  return {
    text: renderStatusText({ model: m.model, effort: m.effort, title: m.title, usedTokens: m.used, windowTokens: m.window, limits: global }, look),
    tooltip: [
      `${prettyModel(m.model)}${m.effort ? ' · ' + m.effort : ''}`,
      t('Контекст: {used} из {total} токенов ({pct}%)', { used: m.used.toLocaleString(locale()), total: m.window.toLocaleString(locale()), pct }),
      t('Вид строки — Настройки → Строка состояния. Щелчок — панель «Агент»'),
    ].join('\n'),
    kind: levelOf(pct, look),
  }
}

/** Модель и контекст чата не по основному входу: «Codex · gpt-6.2 · 34%». */
function otherModel(tg: StatusTarget, look: Partial<StatusLook>): StatusText {
  const name = tg.accountLabel && tg.provider !== 'codex-chatgpt' && tg.provider !== 'grok-subscription' ? tg.accountLabel : providerName(tg.provider)
  const pct = tg.context ? pctUsed(tg.context.used, tg.context.window) : null
  const parts = [name, tg.model ? prettyModel(tg.model) : '', pct !== null ? `${pct}%` : tg.provider === 'local-openai' ? t('локальная') : ''].filter(Boolean)
  return {
    text: parts.join(' · '),
    icon: 'hubot',
    tooltip: [
      `${providerName(tg.provider)}${tg.accountLabel ? ` — ${tg.accountLabel}` : ''}`,
      tg.model ? t('Модель: {model}', { model: tg.model }) : '',
      tg.context ? t('Контекст: {used} из {total} токенов ({pct}%)', { used: tg.context.used.toLocaleString(locale()), total: tg.context.window.toLocaleString(locale()), pct: pct ?? 0 }) : '',
      t('Щелчок — статистика'),
    ]
      .filter(Boolean)
      .join('\n'),
    kind: pct !== null ? levelOf(pct, look) : 'normal',
  }
}

/** Окна 5 ч / 7 дней: текст (`label` — по процентам окон), подсказка со сбросами, подсветка по порогам строки. */
function windows(label: (five: string, seven: string) => string, l: LimitsSnapshot, title: string, look: Partial<StatusLook>, now: number): StatusText {
  return {
    text: label(pctOf(l.fiveHour?.utilization), pctOf(l.sevenDay?.utilization)),
    icon: 'dashboard',
    tooltip: [
      title,
      t('5 часов: {pct} · сброс {when}', { pct: pctOf(l.fiveHour?.utilization), when: when(l.fiveHour?.resetsAt, now) }),
      t('7 дней: {pct} · сброс {when}', { pct: pctOf(l.sevenDay?.utilization), when: when(l.sevenDay?.resetsAt, now) }),
      ...(l.perModel ?? []).map((m) => t('{name} за неделю: {pct}', { name: m.name, pct: pctOf(m.utilization) })),
      l.overage?.enabled ? t('Сверх лимита: {pct}', { pct: pctOf(l.overage.utilization) }) : '',
      t('Обновлено {time}. Щелчок — статистика', { time: new Date(l.fetchedAt).toLocaleTimeString(locale()) }),
    ]
      .filter(Boolean)
      .join('\n'),
    kind: levelOf(worstPct(l), look),
  }
}

/** Лимиты основного входа Claude (или заглушка, пока не пришли). */
function claudeLimits(global: LimitsSnapshot | null, look: Partial<StatusLook>, now: number): StatusText {
  if (!global)
    return {
      text: t('Лимиты: ждём ответа сервера'),
      icon: 'dashboard',
      tooltip: t('Лимиты подписки Claude ещё не получены — придут с первым ответом агента.\nЩелчок, чтобы запросить сейчас'),
      kind: 'normal',
    }
  return windows((five, seven) => t('5ч {five} · 7д {seven}', { five, seven }), global, t('Лимиты подписки Claude'), look, now)
}

/** Лимиты и расход для чата не по основному входу. null — показывать нечего. */
function otherLimits(tg: StatusTarget, look: Partial<StatusLook>, now: number): StatusText | null {
  const cost = tg.costUsd && tg.costUsd > 0 ? tg.costUsd : undefined
  switch (tg.provider) {
    case 'codex-chatgpt':
      return tg.limits
        ? windows((five, week) => t('Codex 5ч {five} · нед {week}', { five, week }), tg.limits, t('Лимиты Codex (подписка ChatGPT)'), look, now)
        : { text: t('Codex: лимиты придут с ответом'), icon: 'dashboard', tooltip: t('Codex присылает лимиты 5 часов и недели с первым ходом.'), kind: 'normal' }
    case 'claude-subscription':
      return tg.limits
        ? windows(
            (five, seven) => t('{name}: 5ч {five} · 7д {seven}', { name: tg.accountLabel ?? 'Claude', five, seven }),
            tg.limits,
            t('Лимиты подписки аккаунта «{name}»', { name: tg.accountLabel ?? 'Claude' }),
            look,
            now,
          )
        : {
            text: t('{name}: лимиты придут с ответом', { name: tg.accountLabel ?? 'Claude' }),
            icon: 'dashboard',
            tooltip: t('Лимиты этого аккаунта приходят с ответами агента.'),
            kind: 'normal',
          }
    case 'grok-subscription':
      return {
        text: cost ? t('Grok · вкладка ≈{sum}', { sum: usd(cost) }) : t('Grok · лимитов не сообщает'),
        icon: 'dashboard',
        tooltip: [t('Grok не сообщает лимиты подписки.'), cost ? t('Стоимость вкладки — оценка Grok по тарифам, не счёт.') : '', t('Щелчок — статистика')]
          .filter(Boolean)
          .join('\n'),
        kind: 'normal',
      }
    case 'kimi-code':
      return {
        text: t('Kimi · лимитов не сообщает'),
        icon: 'dashboard',
        tooltip: [t('Kimi Code не отдаёт остаток квоты: он — в консоли Kimi Code (окно 5 часов и месячная квота).'), t('Щелчок — статистика')].join('\n'),
        kind: 'normal',
      }
    case 'anthropic-api':
    case 'openai-api':
      return cost
        ? {
            text: t('вкладка {sum}', { sum: usd(cost) }),
            icon: 'dashboard',
            tooltip: [t('Оплата по ключу API: стоимость этой вкладки с открытия.'), t('Лимитов подписки у ключа нет.'), t('Щелчок — статистика')].join('\n'),
            kind: 'normal',
          }
        : null
    default:
      return null
  }
}

/** Строка состояния для вкладки: модель и контекст, лимиты (или расход) — по провайдеру её чата. */
export function statusFor(input: StatusInput): { model: StatusText | null; limits: StatusText | null } {
  const now = input.now ?? Date.now()
  const tg = input.target
  if (tg && !(tg.provider === 'claude-subscription' && tg.main)) return { model: otherModel(tg, input.look), limits: otherLimits(tg, input.look, now) }
  const limits = claudeLimits(input.global, input.look, now)
  // основной вход Claude: контекст из SDK чата, иначе — из журнала сессии
  const ctx = tg?.context ? { model: tg.model, effort: tg.effort, title: tg.title, used: tg.context.used, window: tg.context.window } : input.journal ? { ...input.journal, effort: tg?.effort } : null
  if (ctx) return { model: claudeModel(ctx, input.global, input.look), limits }
  if (tg?.model) return { model: { text: prettyModel(tg.model), icon: 'hubot', tooltip: t('Модель чата'), kind: 'normal' }, limits }
  return { model: null, limits }
}

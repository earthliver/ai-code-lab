import type { SessionMeta } from '@efpat/shared/history'
import { locale, t } from '@efpat/shared/i18n'
import { basename } from '../files/paths'

/** Подписи и форматы для истории: даты в локали интерфейса, объёмы, виды сообщений. */

export const KIND_LABEL: Record<string, string> = {
  title: t('заголовок'),
  prompt: t('запрос'),
  queued_prompt: t('запрос в очереди'),
  user_choice: t('выбор'),
  answer: t('ответ'),
  thinking: t('мысли'),
  tool_call: t('инструмент'),
  tool_result: t('результат'),
  command: t('команда'),
  command_output: t('вывод команды'),
  bash: t('оболочка'),
  compact_summary: t('сводка сжатия'),
  subagent_prompt: t('задание субагенту'),
  subagent_answer: t('итог субагента'),
  plan: t('план'),
  system: t('служебное'),
  api_error: t('ошибка API'),
  interrupt: t('прерывание'),
}

/** Значение фасета → поле запроса (щелчок по фасету добавляет его в строку). */
export const KIND_FILTER: Record<string, string> = {
  prompt: 'in:prompt',
  queued_prompt: 'in:prompt',
  answer: 'in:answer',
  thinking: 'in:thinking',
  tool_call: 'in:tool',
  tool_result: 'in:result',
  command: 'in:command',
  command_output: 'in:command',
  bash: 'in:command',
  compact_summary: 'in:summary',
  subagent_prompt: 'in:subagent',
  subagent_answer: 'in:subagent',
  plan: 'in:plan',
  title: 'in:title',
  user_choice: 'in:choice',
  api_error: 'in:error',
}

const DAY = 86_400_000

export function dayStart(ts: number): number {
  const d = new Date(ts)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

/** Группа по дате для списка сессий: Сегодня / Вчера / На этой неделе / месяц. */
export function dateBucket(ts: number | null, now = Date.now()): string {
  if (!ts) return t('Без даты')
  const today = dayStart(now)
  if (ts >= today) return t('Сегодня')
  if (ts >= today - DAY) return t('Вчера')
  if (ts >= today - 6 * DAY) return t('На этой неделе')
  const d = new Date(ts)
  const m = d.toLocaleString(locale(), { month: 'long', year: 'numeric' }).replace(' г.', '') // i18n-ignore хвост «г.» русской локали
  return m[0]!.toUpperCase() + m.slice(1)
}

export function shortTime(ts: number | null, now = Date.now()): string {
  if (!ts) return ''
  const d = new Date(ts)
  if (ts >= dayStart(now)) return d.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })
  if (d.getFullYear() === new Date(now).getFullYear()) return d.toLocaleDateString(locale(), { day: 'numeric', month: 'short' })
  return d.toLocaleDateString(locale(), { day: 'numeric', month: 'short', year: 'numeric' })
}

export function fullTime(ts: number | null): string {
  return ts ? new Date(ts).toLocaleString(locale(), { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''
}

export const fmtNum = (n: number) => n.toLocaleString(locale())

export function fmtTokens(n: number): string {
  // дробная часть — по локали: 1,2 млн / 1.2M
  if (n >= 1e6) return t('{n} млн', { n: (n / 1e6).toLocaleString(locale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })
  if (n >= 1e3) return t('{n} тыс.', { n: Math.round(n / 1e3) })
  return String(n)
}

export function projectName(p: string | null): string {
  return p ? basename(p) || p : t('без папки')
}

export function sessionIcon(m: SessionMeta): string {
  if (m.source === 'plan') return 'list-ordered'
  if (m.source === 'app') return m.entrypoint === 'grok-subscription' ? 'comment' : m.entrypoint === 'local-openai' ? 'server' : 'key'
  if (m.historyOnly) return 'history'
  if (m.nSubagents) return 'type-hierarchy-sub'
  return 'comment-discussion'
}

export function modelShort(m: string): string {
  return m.replace(/^claude-/, '').replace(/-\d{8}$/, '')
}

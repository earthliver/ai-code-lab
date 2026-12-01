import { isForgeFilePath, type ForgeFileDiff, type ForgeTreeEntry, type PipelineStatus } from '@efpat/shared/forge'
import { ForgeError } from './http'

/** Ответ API как есть: поля читаем с проверкой типов на месте. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type J = any

/** Предел одного патча в ответе: дальше — «слишком большой», патч не передаём. */
export const PATCH_LIMIT = 256 * 1024
/** Предел файлов в одном MR/коммите. */
export const FILES_LIMIT = 300
/** Хвост журнала джоба, символов. */
export const LOG_TAIL = 200_000
/** Записей одной папки репозитория. */
export const TREE_LIMIT = 1000

export const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d)
export const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

/** Статус пайплайна/джоба GitLab → общий. */
export function gitlabStatus(s: unknown): PipelineStatus {
  switch (s) {
    case 'running':
      return 'running'
    case 'success':
      return 'success'
    case 'failed':
      return 'failed'
    case 'canceled':
    case 'canceling':
      return 'canceled'
    case 'skipped':
      return 'skipped'
    case 'manual':
      return 'manual'
    case 'created':
    case 'waiting_for_resource':
    case 'waiting_for_callback':
    case 'preparing':
    case 'pending':
    case 'scheduled':
      return 'pending'
    default:
      return 'neutral'
  }
}

/** Статус запуска/джоба GitHub Actions (status + conclusion) → общий. */
export function githubStatus(status: unknown, conclusion: unknown): PipelineStatus {
  if (status !== 'completed') return status === 'in_progress' ? 'running' : 'pending'
  switch (conclusion) {
    case 'success':
      return 'success'
    case 'failure':
    case 'timed_out':
    case 'startup_failure':
      return 'failed'
    case 'cancelled':
      return 'canceled'
    case 'skipped':
      return 'skipped'
    case 'action_required':
      return 'manual'
    default:
      return 'neutral'
  }
}

/** Патч файла с пределом размера. */
export function capPatch(f: ForgeFileDiff): ForgeFileDiff {
  if (f.patch && f.patch.length > PATCH_LIMIT) return { ...f, patch: undefined, tooLarge: true }
  return f
}

/** Журнал CI без ANSI-цветов и служебных меток разделов GitLab, только хвост. */
export function cleanLog(text: string): { text: string; truncated: boolean } {
  const clean = text
    .replace(/section_(start|end):\d+:[^\r\n\u001b]*\r?(\u001b\[0K)?/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/^.*\r(?!\n)/gm, '')
  if (clean.length <= LOG_TAIL) return { text: clean, truncated: false }
  return { text: clean.slice(-LOG_TAIL), truncated: true }
}

/** Секунды между двумя ISO-датами; нет одной — undefined. */
export function secondsBetween(a: unknown, b: unknown): number | undefined {
  if (typeof a !== 'string' || typeof b !== 'string') return undefined
  const d = (Date.parse(b) - Date.parse(a)) / 1000
  return Number.isFinite(d) && d >= 0 ? Math.round(d) : undefined
}

/** Первая строка сообщения коммита. */
export const titleOf = (message: string) => message.split(/\r?\n/, 1)[0] ?? ''

/** Папки первыми, затем по имени без учёта регистра. */
export function sortTree(entries: ForgeTreeEntry[]): ForgeTreeEntry[] {
  const rank = (e: ForgeTreeEntry) => (e.type === 'dir' ? 0 : e.type === 'submodule' ? 1 : 2)
  return entries.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }))
}

/** Проверить путь файла/папки ('' — корень, если можно) — до того, как он попадёт в адрес API. */
export function filePath(p: string, allowRoot = false): string {
  if (allowRoot && p === '') return p
  if (!isForgeFilePath(p)) throw new ForgeError('BAD_REQUEST', `bad file path: ${p.slice(0, 100)}`)
  return p
}

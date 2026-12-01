import type { ForgeKind, ForgeMergeBlocker, ForgeMrState, PipelineStatus } from '@efpat/shared/forge'
import { t } from '@efpat/shared/i18n'
import { connectionOf } from './store'

/** Номер запроса: !12 у GitLab, #12 у GitHub. */
export function mrRef(conn: string, n: number): string {
  return `${connectionOf(conn)?.kind === 'github' ? '#' : '!'}${n}`
}

/** Как сервер называет запрос: «запрос на слияние» (GitLab) или «pull request» (GitHub). */
export function mrWord(kind: ForgeKind | undefined): string {
  return kind === 'github' ? t('Pull request') : t('Запрос на слияние')
}

export function mrStateLabel(s: ForgeMrState): { label: string; icon: string; color: string } {
  switch (s) {
    case 'merged':
      return { label: t('слит'), icon: 'git-merge', color: 'var(--c-graph-4)' }
    case 'closed':
      return { label: t('закрыт'), icon: 'git-pull-request-closed', color: 'var(--c-error)' }
    case 'locked':
      return { label: t('заблокирован'), icon: 'lock', color: 'var(--c-fg-muted)' }
    default:
      return { label: t('открыт'), icon: 'git-pull-request', color: 'var(--c-success)' }
  }
}

export function pipelineLabel(s: PipelineStatus): { label: string; icon: string; color: string } {
  switch (s) {
    case 'running':
      return { label: t('идёт'), icon: 'sync codicon-modifier-spin', color: 'var(--c-accent)' }
    case 'pending':
      return { label: t('в очереди'), icon: 'clock', color: 'var(--c-warning)' }
    case 'success':
      return { label: t('успешно'), icon: 'pass-filled', color: 'var(--c-success)' }
    case 'failed':
      return { label: t('ошибка'), icon: 'error', color: 'var(--c-error)' }
    case 'canceled':
      return { label: t('отменён'), icon: 'circle-slash', color: 'var(--c-fg-muted)' }
    case 'skipped':
      return { label: t('пропущен'), icon: 'debug-step-over', color: 'var(--c-fg-muted)' }
    case 'manual':
      return { label: t('ждёт запуска вручную'), icon: 'play-circle', color: 'var(--c-warning)' }
    default:
      return { label: t('без итога'), icon: 'circle-large-outline', color: 'var(--c-fg-muted)' }
  }
}

export function blockerText(b: ForgeMergeBlocker, raw?: string): string {
  switch (b) {
    case 'conflict':
      return t('конфликты с целевой веткой')
    case 'draft':
      return t('черновик (draft)')
    case 'ci_failed':
      return t('пайплайн должен пройти успешно')
    case 'ci_running':
      return t('пайплайн ещё идёт')
    case 'not_approved':
      return t('нужны одобрения')
    case 'discussions':
      return t('есть нерешённые обсуждения')
    case 'need_rebase':
      return t('ветку нужно перебазировать')
    case 'no_permission':
      return t('нет прав на слияние')
    case 'not_open':
      return t('запрос не открыт')
    case 'checking':
      return t('сервер ещё проверяет, можно ли слить')
    default:
      return raw ? t('сервер не разрешает слияние ({raw})', { raw }) : t('сервер не разрешает слияние')
  }
}

export function methodLabel(m: 'merge' | 'squash' | 'rebase'): string {
  return m === 'squash' ? t('Одним коммитом (squash)') : m === 'rebase' ? t('Перебазированием (rebase)') : t('Коммитом слияния (merge)')
}

/** Длительность «2 мин 30 с». */
export function durationText(sec?: number): string {
  if (sec === undefined) return ''
  if (sec < 60) return t('{n} с', { n: sec })
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return s ? t('{m} мин {s} с', { m, s }) : t('{m} мин', { m })
}

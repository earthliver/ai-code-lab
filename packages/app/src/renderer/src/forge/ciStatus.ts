import type { PipelineStatus } from '@efpat/shared/forge'
import { t } from '@efpat/shared/i18n'
import { registerCommands } from '../commands/registry'
import { currentRepo } from '../git/commands'
import { useGit } from '../git/store'
import { invoke, onEvent } from '../ipc'
import { useStatus } from '../state/status'
import { openForgeProject } from './actions'
import { pipelineLabel } from './labels'

/**
 * Строка состояния: последний пайплайн текущей ветки активного репозитория на подключённом сервере. Опрос — раз в
 * минуту и только пока окно в фокусе; через 5 с после push — сразу; при ошибке — реже (до 10 минут).
 */
const ICON: Record<PipelineStatus, string> = {
  running: 'sync~spin',
  pending: 'clock',
  success: 'pass',
  failed: 'error',
  canceled: 'circle-slash',
  skipped: 'debug-step-over',
  manual: 'play-circle',
  neutral: 'circle-large-outline',
}

export function installCiStatus(): void {
  const status = useStatus.getState()
  let key = ''
  let backoff = 60_000
  let timer: number | undefined
  const target = () => {
    const r = currentRepo()
    const head = r?.status?.head
    const conn = r?.remote?.connectionId
    return r && head && conn ? { conn, project: r.remote!.path, ref: head } : null
  }
  const poll = async (force = false) => {
    window.clearTimeout(timer)
    const tg = target()
    if (!tg) {
      key = ''
      status.removeItem('forge.ci')
      return
    }
    const k = `${tg.conn}|${tg.project}|${tg.ref}`
    if (k !== key) {
      key = k
      status.removeItem('forge.ci')
    }
    if (force || document.hasFocus()) {
      try {
        const r = await invoke('forge.pipelines', { ...tg, refresh: true })
        if (key !== k) return
        const p = r.items[0]
        if (!p) status.removeItem('forge.ci')
        else {
          const l = pipelineLabel(p.status)
          status.setItem({
            id: 'forge.ci',
            alignment: 'left',
            priority: 898,
            text: `$(${ICON[p.status]}) CI`,
            tooltip: `${t('Пайплайн ветки {ref}: {status}', { ref: tg.ref, status: l.label })}\n${t('Щелчок — пайплайны проекта')}`,
            command: 'forge.ciOpen',
            kind: p.status === 'failed' ? 'error' : p.status === 'running' || p.status === 'pending' ? 'accent' : 'normal',
          })
        }
        backoff = 60_000
      } catch {
        backoff = Math.min(backoff * 2, 600_000)
      }
    }
    timer = window.setTimeout(() => void poll(), backoff)
  }
  registerCommands([
    {
      id: 'forge.ciOpen',
      title: t('Пайплайны текущей ветки'),
      category: 'Git',
      when: () => !!target(),
      run: () => {
        const tg = target()
        if (tg) openForgeProject(tg.conn, tg.project, 'pipelines')
      },
    },
  ])
  // сменился активный репозиторий или ветка — сразу; после push — через 5 с (пайплайн успевает появиться)
  useGit.subscribe(() => {
    const tg = target()
    const k = tg ? `${tg.conn}|${tg.project}|${tg.ref}` : ''
    if (k !== key) void poll(true)
  })
  onEvent('git.progress', (p) => {
    if (p.op === 'push' && p.done && !p.error) window.setTimeout(() => void poll(true), 5000)
  })
  window.addEventListener('focus', () => void poll())
  void poll(true)
}

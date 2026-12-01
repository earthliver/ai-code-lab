import { AGENT_STATUS_TEXT, PHASE_TEXT, type AgentPanelData } from '@efpat/shared/agentkit'
import { t } from '@efpat/shared/i18n'
import { registerCommands } from '../commands/registry'
import { useLayout } from '../state/layout'
import { useStatus } from '../state/status'
import { useSkills } from '../skills/store'
import { openSkillsCatalog } from '../skills/SkillsView'
import { duration } from './AgentView'
import { installAgentFocus, useAgent } from './store'

const truncate = (s: string, n: number) => {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length <= n ? one : one.slice(0, n - 1) + '…'
}

function showAgentPanel(): void {
  useLayout.setState({ secondaryVisible: true })
}

export function registerAgentCommands(): () => void {
  installAgentFocus()
  return registerCommands([
    { id: 'agent.show', title: t('Показать панель «Агент»'), category: t('Агент'), run: showAgentPanel },
    { id: 'agent.refresh', title: t('Обновить панель «Агент»'), category: t('Агент'), run: () => useAgent.getState().refresh() },
    { id: 'agent.togglePin', title: t('Закрепить / открепить сессию в панели «Агент»'), category: t('Агент'), run: () => useAgent.getState().togglePin() },
    { id: 'agent.toggleScope', title: t('Субагенты: эта сессия / все активные'), category: t('Агент'), run: () => useAgent.getState().toggleScope() },
    { id: 'skills.open', title: t('Каталог скилов'), category: t('Скилы'), run: () => openSkillsCatalog() },
    { id: 'skills.problems', title: t('Скилы с проблемами во frontmatter'), category: t('Скилы'), run: () => openSkillsCatalog({ filter: 'problems' }) },
    { id: 'skills.refresh', title: t('Обновить список скилов'), category: t('Скилы'), run: () => useSkills.getState().refresh() },
  ])
}

/** Сводка как у расширения Claude Agents: работающие субагенты, задачи, что сейчас делается. */
function summaryText(d: AgentPanelData): string {
  const parts: string[] = []
  // отработавшие раньше окна (в панели — свёрнутым списком) строку состояния не занимают
  const agents = d.agents.filter((a) => !a.earlier)
  const running = agents.filter((a) => a.status === 'running').length
  const stalled = agents.filter((a) => a.status === 'stalled').length
  if (running) parts.push(`$(sync~spin) ${running}`)
  if (stalled) parts.push(`$(warning) ${stalled}`)
  if (!running && !stalled && agents.length) parts.push(`$(pass-filled) ${agents.length}`)
  const tasks = d.board?.tasks ?? []
  if (tasks.length) {
    parts.push(`$(checklist) ${tasks.filter((x) => x.status === 'completed').length}/${tasks.length}`)
    const active = tasks.find((x) => x.status === 'in_progress')
    if (active) parts.push(truncate(active.activeForm ?? active.subject, 40))
  } else if (d.plan?.progress.total) {
    parts.push(`$(checklist) ${d.plan.progress.done}/${d.plan.progress.total}`)
  }
  return parts.join(' · ')
}

function summaryTooltip(d: AgentPanelData): string {
  const lines = [t('Агент — {title} · {phase}', { title: d.title ?? d.sessionId.slice(0, 8), phase: PHASE_TEXT[d.phase] })]
  const tasks = d.board?.tasks ?? []
  if (tasks.length) {
    lines.push('', t('Задачи — {done} из {total}', { done: tasks.filter((x) => x.status === 'completed').length, total: tasks.length }))
    for (const task of tasks.filter((x) => x.status !== 'completed').slice(0, 8)) lines.push(`${task.status === 'in_progress' ? '▶' : '○'} ${truncate(task.subject, 60)}`)
  }
  const agents = d.agents.filter((a) => !a.earlier)
  if (agents.length) {
    lines.push('')
    for (const a of agents.slice(0, 12)) {
      const bits = [AGENT_STATUS_TEXT[a.status], a.currentTool, (a.status === 'running' || a.status === 'stalled') && a.startedAt ? duration(Date.now() - a.startedAt) : '']
      lines.push(`• ${a.description ?? a.id.slice(0, 8)} — ${bits.filter(Boolean).join(', ')}`)
    }
    if (agents.length > 12) lines.push(t('…ещё {n}', { n: agents.length - 12 }))
  }
  if (d.plan) lines.push('', t('План «{title}» — {done} из {total}', { title: d.plan.title, done: d.plan.progress.done, total: d.plan.progress.total }))
  lines.push('', t('Щелчок — панель «Агент»'))
  return lines.join('\n')
}

/** Строка состояния: сводка агента и число скилов (модель, контекст и лимиты — модуль «Строка лимитов»). */
export function syncAgentStatus(): void {
  const status = useStatus.getState()

  const render = () => {
    const { focus, data } = useAgent.getState()

    // сводка агентов и задач
    const text = data && data.sessionId === focus?.sessionId ? summaryText(data) : ''
    if (text) {
      status.setItem({ id: 'agent.summary', alignment: 'right', priority: 850, text, tooltip: summaryTooltip(data!), command: 'agent.show' })
    } else status.removeItem('agent.summary')
  }

  useAgent.subscribe((s, prev) => {
    if (s.data !== prev.data || s.focus !== prev.focus) render()
  })

  // число скилов: «$(library) 42 $(warning) 2»
  useSkills.subscribe((s) => {
    const snap = s.snap
    if (!snap) return
    const c = snap.counts
    const parts = Object.entries({ user: t('свои'), project: t('проекта'), claudeai: 'claude.ai', plugin: t('плагины'), builtin: t('встроенные') })
      .filter(([k]) => c[k as keyof typeof c])
      .map(([k, label]) => `${label} — ${c[k as keyof typeof c]}`)
    status.setItem({
      id: 'skills.count',
      alignment: 'right',
      priority: 790,
      text: `$(library) ${c.count}${c.problems ? ` $(warning) ${c.problems}` : ''}`,
      tooltip: [
        t('Скилы Claude Code — {n}', { n: c.count }),
        parts.join(' · '),
        c.problems ? t('С проблемами во frontmatter — {n}: {names}', { n: c.problems, names: snap.skills.filter((x) => x.problems.length).map((x) => x.name).join(', ') }) : '',
        snap.session ? t('Встроенные — по журналу сессии (Claude Code {version})', { version: snap.session.version ?? '?' }) : t('Журнала сессии для этой папки нет — встроенные скилы не показаны'),
        t('Щелчок — каталог скилов'),
      ]
        .filter(Boolean)
        .join('\n'),
      command: c.problems ? 'skills.problems' : 'skills.open',
      kind: c.problems ? 'warning' : 'normal',
    })
  })
}

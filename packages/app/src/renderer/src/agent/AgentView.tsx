import { useState, useSyncExternalStore, type ReactNode } from 'react'
import {
  AGENT_STATUS_TEXT,
  PHASE_TEXT,
  type AgentRow,
  type AgentStatus,
  type ContextView,
  type PlanNodeView,
  type PlanView,
  type TaskBoard,
  type TaskItem,
} from '@efpat/shared/agentkit'
import { formatTokens, levelOf, pctUsed, prettyModel, resetAt, timeLeft } from '@efpat/shared/statusFormat'
import { t, tp } from '@efpat/shared/i18n'
import { Placeholder, Section } from '../views/Section'
import { openTranscript } from '../history/actions'
import { historyCall } from '../history/client'
import { getChat, subscribeChat } from '../chat/store'
import { openEditor } from '../editors/registry'
import { openFileAt } from '../editors/file/reveal'
import { useApp } from '../state/app'
import { useAgent } from './store'

const STATUS_ICON: Record<AgentStatus, string> = {
  running: 'sync codicon-modifier-spin',
  idle: 'debug-pause',
  finished: 'pass-filled',
  failed: 'error',
  stalled: 'warning',
  stopped: 'circle-slash',
}

export function duration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return ''
  const s = Math.floor(ms / 1000)
  if (s < 60) return t('{s}с', { s })
  const m = Math.floor(s / 60)
  if (m < 60) return t('{m}м {s}с', { m, s: String(s % 60).padStart(2, '0') })
  const h = Math.floor(m / 60)
  if (h < 24) return t('{h}ч {m}м', { h, m: String(m % 60).padStart(2, '0') })
  return t('{d}д {h}ч', { d: Math.floor(h / 24), h: h % 24 })
}

function shortModel(model?: string): string {
  if (!model) return ''
  const m = /(opus|sonnet|haiku|fable)/i.exec(model)
  return m ? m[1]!.toLowerCase() : model.replace(/^claude-/, '')
}

/** перерисовка по событиям чата (контекст и стоимость из SDK точнее журнала) */
function useChatVersion(chatId: string | undefined): number {
  return useSyncExternalStore(
    (cb) => (chatId ? subscribeChat(chatId, cb) : () => {}),
    () => (chatId ? getChat(chatId).builder.version : 0),
  )
}

export function AgentView() {
  const { focus, pinned, scopeAll, data, error } = useAgent()
  const togglePin = useAgent((s) => s.togglePin)
  const toggleScope = useAgent((s) => s.toggleScope)
  const refresh = useAgent((s) => s.refresh)
  useChatVersion(focus?.chatId)

  if (!focus)
    return <Placeholder icon="hubot" title={t('Нет активной сессии')} text={t('Откройте чат или транскрипт сессии Claude Code — здесь появятся субагенты, задачи, план и контекст.')} />

  const chat = focus.chatId ? getChat(focus.chatId) : null
  const sdkCtx = chat?.builder.context
  const context: ContextView | null = sdkCtx
    ? { model: sdkCtx.model ?? chat?.builder.session?.model, usedTokens: sdkCtx.usedTokens, windowTokens: sdkCtx.maxTokens, estimated: false, percent: sdkCtx.percent }
    : (data?.context ?? null)
  const title = focus.title ?? data?.title ?? (focus.sessionId ? focus.sessionId.slice(0, 8) : t('Новый чат'))

  return (
    <div className="view agent-view">
      <div className="agent-head">
        <i className={`codicon codicon-${focus.source === 'chat' ? 'comment-discussion' : 'history'}`} />
        <div className="ellipsis agent-head-title" title={data?.file ?? title}>
          {title}
        </div>
        {data?.live && <i className="codicon codicon-circle-filled live-dot" title={t('Журнал менялся в последние 2 минуты')} />}
        <button className={`icon-btn toggle${scopeAll ? ' on' : ''}`} title={t('Субагенты всех активных сессий')} onClick={toggleScope}>
          <i className="codicon codicon-layers" />
        </button>
        <button className={`icon-btn toggle${pinned ? ' on' : ''}`} title={pinned ? t('Открепить: следовать за активной вкладкой') : t('Закрепить эту сессию')} onClick={togglePin}>
          <i className={`codicon codicon-${pinned ? 'pinned' : 'pin'}`} />
        </button>
        <button className="icon-btn" title={t('Обновить')} onClick={() => void refresh()}>
          <i className="codicon codicon-refresh" />
        </button>
      </div>
      {data && (data.board || data.plan) && <div className="agent-phase small muted">{PHASE_TEXT[data.phase]}</div>}
      {error && <div className="agent-note error small">{error}</div>}
      {!focus.sessionId && <div className="agent-note small muted">{t('Сессия начнётся с первым сообщением чата.')}</div>}
      <div className="agent-sections scroll-y">
        <AgentsSection agents={data?.agents ?? []} all={scopeAll} history={focus.history} />
        {data?.board && <TasksSection board={data.board} />}
        {data?.plan && <PlanSection plan={data.plan} />}
        {data?.note && !data.board && !data.plan && <div className="agent-note small muted">{data.note}</div>}
        <ContextSection context={context} effort={chat?.info?.effort} costUsd={chat?.builder.costUsd} />
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------

// свёрнут ли список отработавших раньше — общий для всех сессий, до перезапуска
let earlierOpen = false

function AgentsSection({ agents, all, history }: { agents: AgentRow[]; all: boolean; history: boolean }) {
  const finishedMin = useApp((s) => s.settings?.agents.finishedWindowMinutes ?? 60)
  const [open, setOpenState] = useState(earlierOpen)
  const setOpen = (v: boolean) => {
    earlierOpen = v
    setOpenState(v)
  }
  const now = Date.now()
  const running = agents.filter((a) => a.status === 'running').length
  const recent = agents.filter((a) => !a.earlier)
  const earlier = agents.filter((a) => a.earlier)
  const row = (a: AgentRow) => {
    const took = a.status === 'running' ? now - (a.startedAt ?? a.lastActivityAt) : a.lastActivityAt - (a.startedAt ?? a.lastActivityAt)
    const meta = [a.workflow ? 'workflow' : a.agentType, shortModel(a.model), a.currentTool && `→ ${a.currentTool}`, took >= 1000 ? duration(took) : '', a.contextTokens ? formatTokens(a.contextTokens) : '']
      .filter(Boolean)
      .join(' · ')
    const tip = [AGENT_STATUS_TEXT[a.status], a.statusNote, a.lastText && t('Последнее: {text}', { text: a.lastText }), a.promptExcerpt && t('Задание: {text}', { text: a.promptExcerpt })].filter(Boolean).join('\n\n')
    return (
      <li
        key={a.filePath}
        className={`list-row two-line agent-row ${a.status}`}
        title={tip}
        onClick={() => openTranscript({ key: `claude:${a.sessionId}`, agentId: a.id, title: a.description ?? a.agentType }, { preview: true })}
      >
        <i className={`codicon codicon-${STATUS_ICON[a.status]} agent-status`} />
        <div className="ellipsis">
          <div className="ellipsis">{a.description ?? a.agentType ?? a.id}</div>
          <div className="muted small ellipsis">{meta}</div>
        </div>
      </li>
    )
  }
  const rows: ReactNode[] = []
  let lastSession = ''
  for (const a of recent) {
    if (all && a.sessionId !== lastSession) {
      lastSession = a.sessionId
      rows.push(
        <li key={'s:' + a.sessionId} className="agent-group muted small ellipsis">
          {a.sessionTitle}
        </li>,
      )
    }
    rows.push(row(a))
  }
  return (
    <Section id="agent.subagents" title={`${t('Субагенты')}${agents.length ? ` · ${running ? t('{n} работает', { n: running }) : agents.length}` : ''}`}>
      {agents.length === 0 ? (
        <div className="muted small pad">
          {all ? t('Ни в одной свежей сессии субагентов нет') : history ? t('Субагентов в этой сессии не было') : t('В этой сессии субагентов пока не было')}
        </div>
      ) : (
        <ul className="list">
          {rows}
          {earlier.length > 0 && (
            <li
              className="list-row agent-earlier muted small"
              role="button"
              aria-expanded={open}
              title={t('Отработали больше {n} мин назад; срок — в настройках, «Держать завершённых, мин»', { n: finishedMin })}
              onClick={() => setOpen(!open)}
            >
              <i className={`codicon codicon-chevron-${open ? 'down' : 'right'}`} />
              <span className="ellipsis">{tp(earlier.length, 'ещё {n} отработавший|ещё {n} отработавших|ещё {n} отработавших')}</span>
            </li>
          )}
          {open && earlier.map(row)}
        </ul>
      )}
    </Section>
  )
}

// ---------------------------------------------------------------------------

const TASK_ICON: Record<TaskItem['status'], string> = { in_progress: 'arrow-circle-right', pending: 'circle-large-outline', completed: 'pass-filled' }
const TASK_RANK: Record<TaskItem['status'], number> = { in_progress: 0, pending: 1, completed: 2 }

function TasksSection({ board }: { board: TaskBoard }) {
  const showCompleted = useApp((s) => s.settings?.agents.showCompletedTasks ?? true)
  const update = useApp((s) => s.updateSettings)
  const done = board.tasks.filter((x) => x.status === 'completed').length
  const open = new Set(board.tasks.filter((x) => x.status !== 'completed').map((x) => x.id))
  // в работе — наверх, сделанное — вниз; внутри группы порядок как у модели
  const tasks = board.tasks
    .map((task, i) => ({ task, i }))
    .filter(({ task }) => showCompleted || task.status !== 'completed')
    .sort((a, b) => TASK_RANK[a.task.status] - TASK_RANK[b.task.status] || a.i - b.i)
    .map(({ task }) => task)
  return (
    <Section
      id="agent.tasks"
      title={`${t('Задачи')} · ${done}/${board.tasks.length}`}
      actions={
        <button className="icon-btn" title={showCompleted ? t('Скрыть выполненные') : t('Показать выполненные')} onClick={() => void update({ agents: { showCompletedTasks: !showCompleted } })}>
          <i className={`codicon codicon-${showCompleted ? 'eye' : 'eye-closed'}`} />
        </button>
      }
    >
      <Meter pct={board.tasks.length ? (done * 100) / board.tasks.length : 0} level="normal" />
      <ul className="list">
        {tasks.map((task) => {
          const waits = task.blockedBy.filter((id) => open.has(id))
          return (
            <li
              key={task.id}
              className={`list-row task-row ${task.status}${task.status === 'in_progress' && task.activeForm ? ' two-line' : ''}`}
              title={[task.subject, task.description, task.owner && t('Исполнитель: {owner}', { owner: task.owner })].filter(Boolean).join('\n\n')}
              onClick={() => task.filePath && openEditor('file', { path: task.filePath })}
            >
              <i className={`codicon codicon-${TASK_ICON[task.status]} task-status`} />
              <div className="ellipsis">
                <div className="ellipsis">
                  {board.family === 'tasks' && <span className="muted">#{task.id} </span>}
                  {task.subject}
                  {waits.length > 0 && <span className="muted small"> · {t('ждёт {ids}', { ids: waits.map((w) => '#' + w).join(', ') })}</span>}
                </div>
                {task.status === 'in_progress' && task.activeForm && <div className="muted small ellipsis">{task.activeForm}</div>}
              </div>
            </li>
          )
        })}
      </ul>
      {board.stale && <div className="muted small pad">{t('Часть файлов задач не дочиталась — картина может быть неполной')}</div>}
    </Section>
  )
}

// ---------------------------------------------------------------------------

const leavesOf = (n: PlanNodeView): PlanNodeView[] => (n.isGroup ? n.children.flatMap(leavesOf) : [n])
const isDone = (n: PlanNodeView) => n.state === 'auto-done' || n.state === 'manual-done'

function evidenceTip(plan: PlanView, n: PlanNodeView): string {
  const words: Record<NonNullable<PlanNodeView['state']>, string> = {
    'auto-done': t('сделан — определено по уликам'),
    'auto-open': t('не сделан'),
    'manual-done': t('отмечен вручную'),
    'manual-open': t('снят вручную'),
  }
  const lines = [n.text, n.state ? words[n.state] : '']
  const ev = n.evidence
  if (ev?.reason) lines.push(ev.reason)
  for (const h of ev?.hits ?? []) lines.push(`• ${h.text} — ${h.detail}`)
  for (const m of ev?.missing ?? []) lines.push(`• ${t('{file} — не найден или не менялся', { file: m })}`)
  if (ev && !ev.tokens && !ev.reason) lines.push(t('В пункте нет файлов и команд — определить автоматически нечем.'))
  lines.push(t('{title}, строка {line}', { title: plan.title, line: n.line + 1 }))
  return lines.filter(Boolean).join('\n')
}

function PlanSection({ plan }: { plan: PlanView }) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const refresh = useAgent((s) => s.refresh)
  const check = async (nodes: PlanNodeView[], wanted: boolean, reset = false) => {
    // щелчок туда, куда и так показывает улика, ручную отметку не создаёт — иначе пункт замёрз бы
    const changes = nodes.map((n) => ({ key: n.key, value: wanted === !!n.auto ? undefined : wanted ? ('done' as const) : ('open' as const) }))
    await historyCall('plan.check', { planPath: plan.filePath, changes, reset })
    await refresh()
  }
  const toggle = (key: string) =>
    setCollapsed((s) => {
      const n = new Set(s)
      if (n.has(key)) n.delete(key)
      else n.add(key)
      return n
    })
  const row = (n: PlanNodeView, depth: number): ReactNode => {
    const leaves = leavesOf(n)
    const checked = leaves.length > 0 && leaves.every(isDone)
    const pad = { paddingLeft: 6 + depth * 14 }
    if (n.isGroup) {
      const open = !collapsed.has(n.key)
      return (
        <div key={n.key}>
          <div className="plan-row group" style={pad}>
            <i className={`codicon codicon-chevron-${open ? 'down' : 'right'} plan-twisty`} onClick={() => toggle(n.key)} />
            {leaves.length > 0 && <input type="checkbox" checked={checked} onChange={(e) => void check(leaves, e.target.checked)} />}
            <span className="ellipsis plan-text" onClick={() => openFileAt(plan.filePath, n.line + 1)}>
              {n.text}
            </span>
            {leaves.length > 0 && <span className="muted small">{`${n.done}/${n.total}`}</span>}
          </div>
          {open && n.children.map((c) => row(c, depth + 1))}
        </div>
      )
    }
    return (
      <div key={n.key} className={`plan-row ${n.state ?? ''}`} style={pad} title={evidenceTip(plan, n)}>
        <span className="plan-twisty" />
        <input type="checkbox" checked={isDone(n)} onChange={(e) => void check([n], e.target.checked)} />
        <span className="ellipsis plan-text" onClick={() => openFileAt(plan.filePath, n.line + 1)}>
          {n.text}
        </span>
        {n.describe && <span className="muted small ellipsis plan-describe">{n.describe}</span>}
      </div>
    )
  }
  const p = plan.progress
  return (
    <Section
      id="agent.plan"
      title={`${t('План')} · ${p.done}/${p.total}`}
      actions={
        <>
          {plan.hasOverrides && (
            <button className="icon-btn" title={t('Сбросить ручные отметки')} onClick={() => void check([], false, true)}>
              <i className="codicon codicon-discard" />
            </button>
          )}
          <button className="icon-btn" title={t('Открыть файл плана')} onClick={() => openFileAt(plan.filePath)}>
            <i className="codicon codicon-go-to-file" />
          </button>
        </>
      }
    >
      <div
        className="plan-title small ellipsis"
        title={`${plan.filePath}\n${t('Автоматически: {auto}, вручную: {manual}', { auto: p.auto, manual: p.manual })}${plan.progressFile ? '\n' + t('Отметки сессии: {file}', { file: plan.progressFile }) : ''}`}
        onClick={() => openFileAt(plan.filePath)}
      >
        {plan.title}
      </div>
      <Meter pct={p.total ? (p.done * 100) / p.total : 0} level="normal" />
      <div className="plan-tree">{plan.items.map((n) => row(n, 0))}</div>
    </Section>
  )
}

// ---------------------------------------------------------------------------

function Meter({ pct, level }: { pct: number; level: 'normal' | 'warning' | 'error' }) {
  return (
    <div className={`meter ${level}`}>
      <div style={{ width: `${Math.max(0, Math.min(100, pct))}%` }} />
    </div>
  )
}

function LimitRow({ label, utilization, resetsAt, weekday }: { label: string; utilization?: number; resetsAt?: number; weekday: boolean }) {
  const look = useApp((s) => s.settings?.statusBar)
  if (utilization === undefined) return null
  const pct = Math.round(utilization * 100)
  const when = resetAt(resetsAt, weekday)
  const left = timeLeft(resetsAt)
  return (
    <div className="ctx-line">
      <div className="ctx-label">
        <span>{label}</span>
        <span className="muted small">
          {pct}%{when ? ` · ${t('сброс {when}', { when })}` : ''}
          {left ? ` (${t('через {left}', { left })})` : ''}
        </span>
      </div>
      <Meter pct={pct} level={levelOf(pct, look)} />
    </div>
  )
}

function ContextSection({ context, effort, costUsd }: { context: ContextView | null; effort?: string; costUsd?: number }) {
  const limits = useAgent((s) => s.limits)
  const look = useApp((s) => s.settings?.statusBar)
  const pct = context ? pctUsed(context.usedTokens, context.windowTokens) : 0
  return (
    <Section id="agent.context" title={t('Контекст и лимиты')}>
      {context ? (
        <div className="ctx-line">
          <div className="ctx-label">
            <span>
              {prettyModel(context.model)}
              {effort ? <span className="muted"> · {effort}</span> : null}
            </span>
            <span className="muted small" title={context.estimated ? t('Окно угадано по имени модели') : undefined}>
              {formatTokens(context.usedTokens)} / {formatTokens(context.windowTokens)} · {pct}%{context.estimated ? ' ≈' : ''}
            </span>
          </div>
          <Meter pct={pct} level={levelOf(pct, look)} />
        </div>
      ) : (
        <div className="muted small pad">{t('Нет данных о контексте')}</div>
      )}
      {limits ? (
        <>
          <LimitRow label={t('5 часов')} utilization={limits.fiveHour?.utilization} resetsAt={limits.fiveHour?.resetsAt} weekday={false} />
          <LimitRow label={t('7 дней')} utilization={limits.sevenDay?.utilization} resetsAt={limits.sevenDay?.resetsAt} weekday />
          {(limits.perModel ?? []).map((m) => (
            <LimitRow key={m.name} label={`${m.name} · ${t('7 дней')}`} utilization={m.utilization} resetsAt={m.resetsAt} weekday />
          ))}
          {limits.overage?.enabled && <LimitRow label={t('Сверх лимита')} utilization={limits.overage.utilization} weekday={false} />}
        </>
      ) : (
        <div className="muted small pad">{t('Лимиты подписки ещё не получены')}</div>
      )}
      {costUsd !== undefined && costUsd > 0 && <div className="muted small pad">{t('Стоимость вкладки по ценам API: {cost}', { cost: '$' + costUsd.toFixed(2) })}</div>}
    </Section>
  )
}

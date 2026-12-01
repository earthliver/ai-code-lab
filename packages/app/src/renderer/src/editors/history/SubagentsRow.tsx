import { useState } from 'react'
import type { SubagentInfo } from '@efpat/shared/agent'
import type { AgentRow } from '@efpat/shared/agentkit'
import type { SubagentRow } from '@efpat/shared/history'
import { t, tp } from '@efpat/shared/i18n'

// свернули / развернули — так же у следующих транскриптов (до перезапуска)
let rowOpen = false

interface Chip {
  key: string
  agentId?: string
  agentType: string | null
  description: string | null
  running: boolean
}

/**
 * Строка «Субагенты» в шапке транскрипта: свёрнута — только число и лампочка с числом работающих; развёрнута —
 * по плашке на субагента (щелчок — его транскрипт), у работающих горит лампочка.
 * Кто работает — знает панель «Агент» (свежая активность в журнале субагента, как у расширения Claude Agents) и
 * лента подключённого чата. Индексу тут верить нельзя: итог субагента в журнале бывает не записан.
 */
export function SubagentsRow({
  rows,
  liveAgents,
  chatSubagents,
  onOpen,
}: {
  rows: SubagentRow[]
  /** субагенты этой сессии по данным панели «Агент» (пусто — сессия не в фокусе панели) */
  liveAgents: AgentRow[]
  /** субагенты подключённого чата (лента) — в том числе новые, которых ещё нет в индексе */
  chatSubagents: SubagentInfo[]
  onOpen: (agentId: string) => void
}) {
  const [open, setOpenState] = useState(rowOpen)
  const setOpen = (v: boolean) => {
    rowOpen = v
    setOpenState(v)
  }
  const runningIds = new Set(liveAgents.filter((a) => a.status === 'running').map((a) => a.id))
  const chatRunning = new Set(chatSubagents.filter((s) => s.status === 'running' && s.toolUseId).map((s) => s.toolUseId!))
  const chips: Chip[] = []
  const seen = new Set<string>()
  // в индексе один субагент бывает несколькими строками (журнал дочитывали) — по одной плашке на агента
  for (const s of [...rows].sort((a, b) => Number(b.hasTranscript) - Number(a.hasTranscript))) {
    if (seen.has(s.agentId)) continue
    seen.add(s.agentId)
    const running = runningIds.has(s.agentId) || chatRunning.has(s.toolUseId ?? '')
    if (!s.hasTranscript && !running) continue
    chips.push({ key: s.agentId, agentId: s.hasTranscript ? s.agentId : undefined, agentType: s.agentType, description: s.description, running })
  }
  // работают, но в индекс ещё не попали
  for (const a of liveAgents)
    if (a.status === 'running' && !seen.has(a.id)) {
      seen.add(a.id)
      chips.push({ key: a.id, agentType: a.agentType ?? null, description: a.description ?? null, running: true })
    }
  const known = new Set(rows.map((r) => r.toolUseId).filter(Boolean))
  for (const s of chatSubagents)
    if (!s.toolUseId || !known.has(s.toolUseId))
      chips.push({ key: `chat:${s.taskId}`, agentType: s.agentType ?? null, description: s.description || null, running: s.status === 'running' })
  if (!chips.length) return null
  const running = chips.filter((c) => c.running).length

  return (
    <div className={`transcript-subagents small${open ? ' open' : ''}`}>
      <button className="subagents-toggle" aria-expanded={open} title={open ? t('Свернуть субагентов') : t('Показать субагентов')} onClick={() => setOpen(!open)}>
        <i className={`codicon codicon-chevron-${open ? 'down' : 'right'}`} />
        <span>{t('Субагенты · {n}', { n: chips.length })}</span>
        {running > 0 && (
          <span className="subagents-running" title={tp(running, '{n} субагент работает|{n} субагента работают|{n} субагентов работают')}>
            <span className="sub-lamp on" />
            {running}
          </span>
        )}
      </button>
      {open &&
        chips.map((c) => (
          <button
            key={c.key}
            className={`chip-btn${c.running ? ' running' : ''}`}
            title={[c.description, c.running ? t('работает') : '', c.agentId ? '' : t('транскрипта ещё нет')].filter(Boolean).join(' · ')}
            disabled={!c.agentId}
            onClick={() => c.agentId && onOpen(c.agentId)}
          >
            {c.running ? <span className="sub-lamp on" /> : <i className="codicon codicon-hubot" />} {c.agentType ?? t('агент')}
            {c.description ? ` · ${c.description}` : ''}
          </button>
        ))}
    </div>
  )
}

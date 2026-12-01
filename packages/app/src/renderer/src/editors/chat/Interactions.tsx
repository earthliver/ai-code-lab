import { useEffect, useRef, useState } from 'react'
import type { InteractionResponse, PermissionModeId, TranscriptItem } from '@efpat/shared/agent'
import { t, tp } from '@efpat/shared/i18n'
import { engineCall } from '../../engine/client'
import { notify } from '../../state/notify'
import { inputOf, toolTitle } from '../../chat/toolInfo'
import { lineDiff } from '../../chat/diff'
import { MarkdownText } from './Items'

type Interaction = Extract<TranscriptItem, { kind: 'interaction' }>

async function respond(chatId: string, requestId: string, response: InteractionResponse): Promise<void> {
  try {
    await engineCall('agent.respond', { chatId, requestId, response })
  } catch (e) {
    notify('error', (e as Error).message)
  }
}

const MODE_TEXT: Record<string, string> = {
  acceptEdits: t('принимать правки'),
  default: t('спрашивать разрешения'),
  auto: t('авто'),
}

/** первые мгновения карточка не принимает нажатий: Enter, нажатый ради сообщения в очередь, не должен одобрить запрос */
const ARM_DELAY_MS = 700

/** куда «Всегда» запишет правило (destination из SDK) */
const WHERE: Record<string, string> = {
  localSettings: t('.claude/settings.local.json проекта'),
  projectSettings: t('.claude/settings.json проекта (общий, попадает в git)'),
  userSettings: t('настройки Claude пользователя — для всех проектов'),
  session: t('только эта сессия'),
  cliArg: t('параметры запуска'),
}

function HiddenLines({ hidden, onShow }: { hidden: number; onShow: () => void }) {
  if (hidden <= 0) return null
  return (
    <div className="muted small">
      {tp(hidden, '…ещё {n} строка|…ещё {n} строки|…ещё {n} строк')}{' '}
      <button className="link-btn" onClick={onShow}>
        {t('Показать всё')}
      </button>
    </div>
  )
}

function PermissionPreview({ toolName, input }: { toolName: string; input: unknown }) {
  const [full, setFull] = useState(false)
  const i = inputOf(input)
  if (toolName === 'Bash' || toolName === 'PowerShell') return <pre className="tool-cmd">{String(i.command ?? '')}</pre>
  if (toolName === 'Edit') {
    const lines = lineDiff(String(i.old_string ?? ''), String(i.new_string ?? ''))
    const shown = full ? lines : lines.slice(0, 80)
    return (
      <>
        <div className="small">{String(i.file_path ?? '')}</div>
        <div className="diff-view">
          {shown.map((l, k) => (
            <div key={k} className={`diff-line ${l.kind}`}>
              <span className="diff-sign">{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ''}</span>
              <span className="diff-text">{l.text || ' '}</span>
            </div>
          ))}
        </div>
        <HiddenLines hidden={lines.length - shown.length} onShow={() => setFull(true)} />
      </>
    )
  }
  if (toolName === 'Write') {
    const lines = String(i.content ?? '').split('\n')
    const shown = full ? lines : lines.slice(0, 20)
    return (
      <>
        <div className="small">{String(i.file_path ?? '')}</div>
        <pre className="tool-output">{shown.join('\n')}</pre>
        <HiddenLines hidden={lines.length - shown.length} onShow={() => setFull(true)} />
      </>
    )
  }
  return <pre className="tool-input">{JSON.stringify(input, null, 2)}</pre>
}

function PermissionCard({ chatId, it }: { chatId: string; it: Interaction }) {
  const req = it.request
  const [denying, setDenying] = useState(false)
  const [remembering, setRemembering] = useState(false)
  const [reason, setReason] = useState('')
  const [armed, setArmed] = useState(false)
  const card = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const id = setTimeout(() => setArmed(true), ARM_DELAY_MS)
    // фокус не на «Разрешить», а на саму карточку — и только если пользователь ничего не печатает
    if (!document.activeElement || document.activeElement === document.body) card.current?.focus({ preventScroll: true })
    return () => clearTimeout(id)
  }, [])
  if (req.kind !== 'permission') return null
  const send = (decision: 'once' | 'session' | 'always' | 'deny') => {
    if (!armed && decision !== 'deny') return
    void respond(chatId, req.requestId, { kind: 'permission', decision, message: decision === 'deny' ? reason : undefined })
  }
  const rules = req.remember ?? []
  const rulesTitle = rules.map((r) => `${r.text} → ${WHERE[r.destination] ?? r.destination}`).join('\n')
  const title = req.title ?? t('Разрешить: {tool}?', { tool: toolTitle(req.toolName) })
  return (
    <div className="interaction permission" ref={card} tabIndex={-1} role="alertdialog" aria-label={title}>
      <div className="interaction-head">
        <i className="codicon codicon-shield" />
        <b>{title}</b>
      </div>
      {req.description && <div className="muted small">{req.description}</div>}
      <PermissionPreview toolName={req.toolName} input={req.input} />
      {denying ? (
        <div className="interaction-row">
          <input className="input" style={{ flex: 1 }} autoFocus placeholder={t('Что сделать вместо этого (необязательно)')} value={reason} onChange={(e) => setReason(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && send('deny')} />
          <button className="btn" onClick={() => send('deny')}>
            {t('Запретить')}
          </button>
          <button className="btn" onClick={() => setDenying(false)}>
            {t('Отмена')}
          </button>
        </div>
      ) : remembering ? (
        <div className="interaction-col">
          <div className="small">{t('«Всегда» запишет правила:')}</div>
          <ul className="interaction-rules">
            {rules.map((r, k) => (
              <li key={k}>
                <code>{r.text}</code> <span className="muted small">→ {WHERE[r.destination] ?? r.destination}</span>
              </li>
            ))}
          </ul>
          <div className="interaction-row">
            <button className="btn" disabled={!armed} onClick={() => send('always')}>
              {t('Записать и разрешить')}
            </button>
            <button className="btn" onClick={() => setRemembering(false)}>
              {t('Отмена')}
            </button>
          </div>
        </div>
      ) : (
        <div className="interaction-row">
          <button className={`btn${req.defaultToNo ? '' : ' primary'}`} disabled={!armed} onClick={() => send('once')}>
            {t('Разрешить')}
          </button>
          <button className="btn" disabled={!armed} onClick={() => send('session')} title={[t('До конца этой сессии'), rulesTitle].filter(Boolean).join('\n')}>
            {t('В этой сессии')}
          </button>
          {req.canRemember && rules.length > 0 && (
            <button className="btn" disabled={!armed} onClick={() => setRemembering(true)} title={t('Показать правила, которые запишутся')}>
              {t('Всегда…')}
            </button>
          )}
          <button className={`btn${req.defaultToNo ? ' primary' : ''}`} onClick={() => setDenying(true)}>
            {t('Запретить…')}
          </button>
        </div>
      )}
    </div>
  )
}

function QuestionCard({ chatId, it }: { chatId: string; it: Interaction }) {
  const req = it.request
  const [picked, setPicked] = useState<Record<string, string[]>>({})
  const [other, setOther] = useState<Record<string, string>>({})
  const [focus, setFocus] = useState<Record<string, string>>({})
  if (req.kind !== 'question') return null
  const toggle = (q: string, label: string, multi: boolean) =>
    setPicked((p) => {
      const cur = p[q] ?? []
      return { ...p, [q]: multi ? (cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label]) : [label] }
    })
  const ready = req.questions.every((q) => (picked[q.question]?.length ?? 0) > 0 || (other[q.question] ?? '').trim())
  const submit = () => {
    const answers: Record<string, string | string[]> = {}
    for (const q of req.questions) {
      const list = [...(picked[q.question] ?? [])]
      const o = (other[q.question] ?? '').trim()
      if (o) list.push(o)
      answers[q.question] = q.multiSelect ? list : (list[0] ?? '')
    }
    void respond(chatId, req.requestId, { kind: 'question', answers })
  }
  return (
    <div className="interaction question">
      {req.questions.map((q) => {
        const preview = q.options.find((o) => o.label === (focus[q.question] ?? picked[q.question]?.[0]))?.preview
        return (
          <div key={q.question} className="question-block">
            <div className="interaction-head">
              <span className="chip">{q.header}</span>
              <b>{q.question}</b>
            </div>
            <div className="options">
              {q.options.map((o) => {
                const on = picked[q.question]?.includes(o.label)
                return (
                  <button
                    key={o.label}
                    className={`option${on ? ' on' : ''}`}
                    onClick={() => toggle(q.question, o.label, q.multiSelect)}
                    onMouseEnter={() => setFocus((f) => ({ ...f, [q.question]: o.label }))}
                  >
                    <i className={`codicon codicon-${q.multiSelect ? (on ? 'check' : 'circle-large-outline') : on ? 'circle-filled' : 'circle-large-outline'}`} />
                    <span>
                      <b>{o.label}</b>
                      {o.description && <span className="muted small"> — {o.description}</span>}
                    </span>
                  </button>
                )
              })}
              <input
                className="input"
                placeholder={t('Другое — свой ответ')}
                value={other[q.question] ?? ''}
                onChange={(e) => setOther((s) => ({ ...s, [q.question]: e.target.value }))}
              />
            </div>
            {preview && (
              <div className="option-preview">
                <MarkdownText text={preview} />
              </div>
            )}
          </div>
        )
      })}
      <div className="interaction-row">
        <button className="btn primary" disabled={!ready} onClick={submit}>
          {t('Ответить')}
        </button>
      </div>
    </div>
  )
}

function PlanCard({ chatId, it }: { chatId: string; it: Interaction }) {
  const req = it.request
  const [revising, setRevising] = useState(false)
  const [feedback, setFeedback] = useState('')
  if (req.kind !== 'plan') return null
  const approve = (mode: PermissionModeId) => void respond(chatId, req.requestId, { kind: 'plan', decision: 'approve', nextMode: mode })
  return (
    <div className="interaction plan">
      <div className="interaction-head">
        <i className="codicon codicon-list-ordered" />
        <b>{t('План готов — одобрить?')}</b>
        {req.filePath && <span className="muted small ellipsis">{req.filePath}</span>}
      </div>
      <div className="plan-body">
        <MarkdownText text={req.markdown} />
      </div>
      {revising ? (
        <div className="interaction-col">
          <textarea className="input" rows={3} autoFocus placeholder={t('Что поправить в плане')} value={feedback} onChange={(e) => setFeedback(e.target.value)} />
          <div className="interaction-row">
            <button className="btn primary" disabled={!feedback.trim()} onClick={() => void respond(chatId, req.requestId, { kind: 'plan', decision: 'revise', feedback })}>
              {t('Отправить замечания')}
            </button>
            <button className="btn" onClick={() => setRevising(false)}>
              {t('Отмена')}
            </button>
          </div>
        </div>
      ) : (
        <div className="interaction-row">
          {req.nextModes.map((m, k) => (
            <button key={m} className={`btn${k === 0 ? ' primary' : ''}`} onClick={() => approve(m)}>
              {t('Одобрить, {mode}', { mode: MODE_TEXT[m] ?? m })}
            </button>
          ))}
          <button className="btn" onClick={() => setRevising(true)}>
            {t('Доработать…')}
          </button>
        </div>
      )}
    </div>
  )
}

export function InteractionCard({ chatId, it }: { chatId: string; it: Interaction }) {
  if (it.state !== 'pending')
    return (
      <div className={`interaction-done ${it.state}`}>
        <i className={`codicon codicon-${it.state === 'answered' ? 'check' : 'circle-slash'}`} />
        <span>{it.summary ?? (it.state === 'answered' ? t('Ответ отправлен') : t('Запрос отменён'))}</span>
        {it.request.kind === 'plan' && (
          <details>
            <summary className="muted small">{t('план')}</summary>
            <MarkdownText text={it.request.markdown} />
          </details>
        )}
      </div>
    )
  if (it.request.kind === 'permission') return <PermissionCard chatId={chatId} it={it} />
  if (it.request.kind === 'question') return <QuestionCard chatId={chatId} it={it} />
  return <PlanCard chatId={chatId} it={it} />
}

import { createContext, memo, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { TranscriptItem, SubagentInfo, TodoItem } from '@efpat/shared/agent'
import { t, tp } from '@efpat/shared/i18n'
import { renderMarkdown } from '../../markdown/render'
import { enhance } from '../../markdown/enhance'
import type { CodeRunner } from '../../markdown/codeRun'
import { useApp } from '../../state/app'
import { invoke } from '../../ipc'
import { engineCall } from '../../engine/client'
import { notify } from '../../state/notify'
import { linkBases, openLink, openPath, showLinkMenu, showLinkPath, showPathMenu } from '../../files/openLink'
import { diffStats, fromStructuredPatch, fromUnifiedDiff, lineDiff, type DiffLine } from '../../chat/diff'
import { inputOf, TOOL_ICON, toolSummary, toolTitle } from '../../chat/toolInfo'
import { Critter } from './Critters'
import { DiffView } from '../../views/DiffLines'
import { noteMarkdown } from '../selectionPort'
import { isWin } from '../../platform'

/** Выполнить блок кода командой «!» в выбранной консоли (кнопка ▶) — только в чате с агентом Claude. */
export const CodeRun = createContext<CodeRunner | null>(null)
/** Рабочая папка чата этой ленты: от неё разрешаются относительные ссылки на файлы в ответах. */
export const FeedCwd = createContext<string | undefined>(undefined)

/** «Доверять папке…»: вопрос задаёт main окном Windows; после — агенты в папке перезапускаются с продолжением. */
function TrustFolderButton({ path }: { path: string }) {
  const [done, setDone] = useState(false)
  if (done) return <span className="chat-notice-done">{t('Папка доверена: файлы проекта подключатся со следующим сообщением.')}</span>
  const run = async () => {
    const r = await invoke('trust.folder', { path })
    if (!r.trusted) return
    await engineCall('agent.retrust', { path })
    setDone(true)
  }
  return (
    <button className="btn small chat-notice-action" onClick={() => void run().catch((e: Error) => notify('error', e.message))}>
      {t('Доверять папке…')}
    </button>
  )
}

export function MarkdownText({ text, streaming }: { text: string; streaming?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const themeKind = useApp((s) => s.themeKind)
  // стиль меняет подсветку блоков кода, даже если светлая/тёмная та же
  const themeId = useApp((s) => s.themeId)
  // строки исходника на блоках и сам исходник: выделение в ленте → Markdown ответа («Спросить ИИ о выделенном»)
  const html = useMemo(() => renderMarkdown(text, { html: false, lines: true }), [text])
  const run = useContext(CodeRun)
  const cwd = useContext(FeedCwd)
  const linkOf = (target: EventTarget) => (target as HTMLElement).closest('a')?.getAttribute('href') ?? null
  useEffect(() => {
    if (!ref.current) return
    ref.current.innerHTML = html
    noteMarkdown(ref.current, text)
    if (!streaming) void enhance(ref.current, themeKind, run ?? undefined)
  }, [html, streaming, themeKind, themeId, run])
  return (
    <div
      ref={ref}
      className="markdown-body chat-md"
      // ссылки открывает приложение: веб-адрес — в браузере, файл — во вкладке или внешней программе (files/openLink.ts)
      onClick={(e) => {
        if (!(e.target as HTMLElement).closest('a')) return
        e.preventDefault()
        const href = linkOf(e.target)
        if (href) void openLink(href, linkBases(cwd))
      }}
      // средняя кнопка открыла бы ссылку новым окном — только глушим
      onAuxClick={(e) => {
        if ((e.target as HTMLElement).closest('a')) e.preventDefault()
      }}
      // ссылку не вытащить на рабочий стол ярлыком на локальный путь (тянут и выделенный текст — тогда цель не элемент)
      onDragStart={(e) => {
        if (e.target instanceof Element && e.target.closest('a')) e.preventDefault()
      }}
      // настоящий путь — в подсказке ссылки: её текст от адреса не зависит
      onMouseOver={(e) => {
        const a = (e.target as HTMLElement).closest('a')
        const href = a?.getAttribute('href')
        if (a && href) showLinkPath(a, href, linkBases(cwd))
      }}
      onContextMenu={(e) => {
        const href = linkOf(e.target)
        if (href) showLinkMenu(e, href, linkBases(cwd))
      }}
    />
  )
}

function FileLink({ path }: { path: string }) {
  return (
    <button className="link-inline" title={path} onClick={() => void openPath(path)} onContextMenu={(e) => showPathMenu(e, path)}>
      {path}
    </button>
  )
}

function Output({ text, truncated }: { text?: string; truncated?: boolean }) {
  if (!text) return null
  return (
    <pre className="tool-output">
      {text}
      {truncated && <span className="muted">{'\n'}{t('…(вывод обрезан)')}</span>}
    </pre>
  )
}

function TodoList({ todos }: { todos: TodoItem[] }) {
  return (
    <ul className="todo-list">
      {todos.map((td, i) => (
        <li key={i} className={`todo ${td.status}`}>
          <i className={`codicon codicon-${td.status === 'completed' ? 'pass-filled' : td.status === 'in_progress' ? 'loading codicon-modifier-spin' : 'circle-large-outline'}`} />
          <span>{td.status === 'in_progress' && td.activeForm ? td.activeForm : td.content}</span>
        </li>
      ))}
    </ul>
  )
}

/** Тело карточки инструмента по его виду. */
function ToolBody({ item }: { item: Extract<TranscriptItem, { kind: 'tool' }> }) {
  const i = inputOf(item.input)
  const structured = item.result?.structured as Record<string, any> | undefined
  switch (item.name) {
    case 'Bash':
    case 'PowerShell':
      return (
        <>
          <pre className="tool-cmd">{`${item.name === 'PowerShell' ? 'PS>' : '$'} ${i.command ?? ''}`}</pre>
          <Output text={item.result?.text} truncated={item.result?.truncated} />
        </>
      )
    case 'Edit':
    case 'MultiEdit': {
      const lines: DiffLine[] = Array.isArray(structured?.structuredPatch) && structured.structuredPatch.length
        ? fromStructuredPatch(structured.structuredPatch)
        : item.name === 'Edit'
          ? lineDiff(String(i.old_string ?? ''), String(i.new_string ?? ''))
          : (i.edits ?? []).flatMap((e: Record<string, string>) => lineDiff(e.old_string ?? '', e.new_string ?? ''))
      return (
        <>
          {i.file_path && <FileLink path={String(i.file_path)} />}
          <DiffView lines={lines} />
          {item.result && !item.result.ok && <Output text={item.result.text} />}
        </>
      )
    }
    // правка файла агентом Codex: unified diff по файлу (новый, изменённый или удалённый)
    case 'ApplyPatch':
      return (
        <>
          {i.file_path && <FileLink path={String(i.file_path)} />}
          {i.move_path && <span className="muted small"> → {String(i.move_path)}</span>}
          {i.diff !== undefined && <DiffView lines={fromUnifiedDiff(String(i.diff), String(i.change ?? ''))} />}
          {item.result && !item.result.ok && <Output text={item.result.text} />}
        </>
      )
    case 'Write': {
      const content = String(i.content ?? '')
      const preview = content.split('\n').slice(0, 30).join('\n')
      return (
        <>
          {i.file_path && <FileLink path={String(i.file_path)} />}
          <pre className="tool-output">{preview + (content.split('\n').length > 30 ? '\n…' : '')}</pre>
          {item.result && !item.result.ok && <Output text={item.result.text} />}
        </>
      )
    }
    case 'Read':
      return (
        <>
          {i.file_path && <FileLink path={String(i.file_path)} />}
          {item.result && !item.result.ok && <Output text={item.result.text} />}
        </>
      )
    case 'TodoWrite':
      return Array.isArray(i.todos) ? <TodoList todos={i.todos as TodoItem[]} /> : null
    default:
      return (
        <>
          {item.input !== '' && (
            <pre className="tool-input">{typeof item.input === 'string' ? item.input : JSON.stringify(item.input, null, 2)}</pre>
          )}
          <Output text={item.result?.text} truncated={item.result?.truncated} />
        </>
      )
  }
}

function StatusIcon({ status }: { status: string }) {
  if (status === 'running') return <i className="codicon codicon-loading codicon-modifier-spin tool-state running" />
  if (status === 'done') return <i className="codicon codicon-check tool-state done" />
  if (status === 'stopped') return <i className="codicon codicon-debug-stop tool-state stopped" />
  return <i className="codicon codicon-error tool-state error" />
}

export const ToolCard = memo(function ToolCard({
  item,
  nested,
  sub,
  childItems,
  actions,
}: {
  item: Extract<TranscriptItem, { kind: 'tool' }>
  nested?: TranscriptItem[]
  sub?: SubagentInfo
  childItems?: (id: string) => TranscriptItem[] | undefined
  /** значки действий в шапке карточки (транскрипт: «показать полностью», «транскрипт субагента») */
  actions?: ReactNode
}) {
  // команда «!» пользователя (bang:…) — раскрыта сразу: ради её вывода её и запускали
  const defaultOpen = item.toolKind === 'edit' || item.toolKind === 'todo' || (item.toolKind === 'shell' && (item.status === 'error' || item.id.startsWith('bang:')))
  const [open, setOpen] = useState(defaultOpen)
  const summary = toolSummary(item.name, item.input)
  if (item.toolKind === 'question' || item.toolKind === 'plan') return null
  const isAgent = item.toolKind === 'agent'
  const stats =
    item.name === 'Edit' && !item.inputPartial
      ? diffStats(lineDiff(String(inputOf(item.input).old_string ?? ''), String(inputOf(item.input).new_string ?? ''), 0))
      : item.name === 'ApplyPatch' && inputOf(item.input).diff !== undefined
        ? diffStats(fromUnifiedDiff(String(inputOf(item.input).diff), String(inputOf(item.input).change ?? '')))
        : null
  return (
    <div className={`tool-card ${item.status}${isAgent ? ' agent' : ''}${item.id.startsWith('bang:') ? ' user-bang' : ''}`}>
      <div className="tool-head" onClick={() => setOpen((o) => !o)}>
        <i className={`codicon codicon-chevron-${open ? 'down' : 'right'} tool-chevron`} />
        <i className={`codicon codicon-${TOOL_ICON[item.toolKind]}`} />
        <span className="tool-title">{isAgent && sub?.agentType ? t('Субагент {type}', { type: sub.agentType }) : toolTitle(item.name)}</span>
        <span className="tool-summary ellipsis">{summary}</span>
        {stats && (
          <span className="tool-stats">
            <span className="add">+{stats.added}</span> <span className="del">−{stats.removed}</span>
          </span>
        )}
        {isAgent && sub?.lastTool && item.status === 'running' && <span className="muted small">{sub.lastTool}</span>}
        {actions && (
          <span className="tool-actions" onClick={(e) => e.stopPropagation()}>
            {actions}
          </span>
        )}
        <StatusIcon status={isAgent && sub ? (sub.status === 'running' ? 'running' : sub.status === 'completed' ? 'done' : sub.status === 'failed' ? 'error' : 'stopped') : item.status} />
      </div>
      {open && (
        <div className="tool-body">
          {isAgent ? (
            <>
              {inputOf(item.input).prompt && <div className="agent-prompt muted small">{String(inputOf(item.input).prompt).slice(0, 600)}</div>}
              <div className="agent-children">
                {(nested ?? []).map((c) => (
                  <ItemView key={c.id} item={c} childItems={childItems} />
                ))}
              </div>
              {sub?.summary && <div className="agent-summary">{sub.summary}</div>}
              {item.result?.text && <MarkdownText text={item.result.text} />}
            </>
          ) : (
            <ToolBody item={item} />
          )}
        </div>
      )}
    </div>
  )
})

export const ItemView = memo(function ItemView({
  item,
  childItems,
  subagent,
  actions,
}: {
  item: TranscriptItem
  childItems?: (id: string) => TranscriptItem[] | undefined
  subagent?: (id: string) => SubagentInfo | undefined
  /** действия: в шапке карточки инструмента, в углу запроса, под ошибкой (у остальных элементов не показываются) */
  actions?: ReactNode
}) {
  switch (item.kind) {
    case 'prompt':
      return (
        <div className={`chat-prompt${item.queued ? ' queued' : ''}`}>
          {actions && <div className="prompt-actions">{actions}</div>}
          <div className="prompt-text">{item.text}</div>
          {item.images ? <div className="muted small">{t('Изображений: {n}', { n: item.images })}</div> : null}
          {item.queued && <div className="muted small">{t('в очереди — отправится после текущего ответа')}</div>}
        </div>
      )
    case 'text':
      return <MarkdownText text={item.text} streaming={item.streaming} />
    case 'thinking':
      return item.text ? (
        <details className="thinking" open={item.streaming}>
          <summary>
            {item.streaming ? <Critter mode="place" /> : <i className="codicon codicon-lightbulb" />} {item.streaming ? t('Размышляет…') : t('Ход мыслей')}
          </summary>
          <div className="thinking-text">{item.text}</div>
        </details>
      ) : null
    case 'tool':
      return <ToolCard item={item} nested={childItems?.(item.id)} sub={subagent?.(item.id)} childItems={childItems} actions={actions} />
    case 'notice':
      return (
        <div className={`chat-notice ${item.level}`}>
          <i className={`codicon codicon-${item.level === 'warning' ? 'warning' : 'info'}`} /> {item.text}
          {item.action?.kind === 'trust-folder' && <TrustFolderButton path={item.action.path} />}
        </div>
      )
    case 'error':
      return (
        <div className="chat-notice error">
          <i className="codicon codicon-error" /> {item.message}
          {actions && <div className="chat-notice-actions">{actions}</div>}
        </div>
      )
    case 'compacted':
      return (
        <div className="chat-divider">
          <span>
            {item.trigger === 'manual' ? t('Контекст сжат вручную') : t('Контекст сжат автоматически')}
            {item.preTokens ? ` · ${t('было {k}k', { k: Math.round(item.preTokens / 1000) })}` : ''}
          </span>
        </div>
      )
    case 'turn':
      return (
        <div className="chat-turn muted small">
          {item.stop === 'interrupted' ? t('Остановлено') : item.stop === 'end_turn' ? t('Готово') : t('Завершено: {reason}', { reason: item.stop })}
          {item.durationMs ? ` · ${t('{s} с', { s: (item.durationMs / 1000).toFixed(1) })}` : ''}
          {item.costUsd !== undefined ? ` · $${item.costUsd.toFixed(3)}` : ''}
        </div>
      )
    case 'summary':
      return (
        <details className="chat-summary" open={item.open}>
          <summary>
            <i className="codicon codicon-note" /> {item.title}
          </summary>
          <MarkdownText text={item.text} />
        </details>
      )
    case 'interaction':
      return null
  }
})

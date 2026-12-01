import { useCallback, useMemo, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode } from 'react'
import { locale, t } from '@efpat/shared/i18n'
import { executeCommand, getCommand } from '../commands/registry'
import { useLayout } from '../state/layout'
import { useApp } from '../state/app'
import { useNotify } from '../state/notify'
import { useStatus, type StatusItem } from '../state/status'
import { getViewContainer, viewContainers } from '../views/registry'
import { Placeholder, SectionsMenuButton, SectionsScope } from '../views/Section'
import { formatKey } from '../commands/keybindings'
import { AgentView } from '../agent/AgentView'
import { ErrorBoundary } from './ErrorBoundary'
import { useProblems } from '../state/problems'
import { openFileAt } from '../editors/file/reveal'
import { showAnchoredMenu, useContextMenu, type MenuEntry } from './ContextMenu'

/** Разделитель с перетаскиванием. axis x — ширина, y — высота; invert — растёт при движении влево/вверх. */
export function Sash(props: { axis: 'x' | 'y'; value: number; min: number; max: number; invert?: boolean; onChange: (v: number) => void }) {
  const start = useRef<{ pos: number; value: number } | null>(null)
  const onDown = useCallback(
    (e: RPointerEvent<HTMLDivElement>) => {
      e.preventDefault()
      ;(e.target as HTMLElement).setPointerCapture(e.pointerId)
      start.current = { pos: props.axis === 'x' ? e.clientX : e.clientY, value: props.value }
      document.body.classList.add(props.axis === 'x' ? 'resizing-x' : 'resizing-y')
    },
    [props.axis, props.value],
  )
  const onMove = (e: RPointerEvent<HTMLDivElement>) => {
    if (!start.current) return
    const delta = (props.axis === 'x' ? e.clientX : e.clientY) - start.current.pos
    const next = start.current.value + (props.invert ? -delta : delta)
    props.onChange(Math.round(Math.max(props.min, Math.min(props.max, next))))
  }
  const onUp = (e: RPointerEvent<HTMLDivElement>) => {
    start.current = null
    ;(e.target as HTMLElement).releasePointerCapture(e.pointerId)
    document.body.classList.remove('resizing-x', 'resizing-y')
  }
  return <div className={`sash sash-${props.axis}`} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} />
}

function ActivityBadge({ use }: { use: () => number | undefined }) {
  const n = use()
  return n ? <span className="activity-badge">{n > 999 ? '999+' : n}</span> : null
}

/**
 * Панель действий — строкой значков над боковой панелью (её частью): в узкой панели значки переносятся на следующую
 * строку. Щелчок по значку открывает его панель; спрятать боковую панель — Ctrl+B или кнопка в заголовке окна
 * (иначе вместе с панелью пропали бы и значки).
 */
export function ActivityBar() {
  const { activeContainer, showContainer } = useLayout()
  // значки разделов модулей появляются и пропадают с галочкой модуля
  useApp((s) => s.settings?.modules)
  return (
    <div className="activitybar" role="tablist">
      <div className="activitybar-top">
        {viewContainers().map((c) => {
          const active = activeContainer === c.id
          return (
            <button key={c.id} className={`activity-item${active ? ' active' : ''}`} title={c.title} role="tab" aria-selected={active} onClick={() => showContainer(c.id)}>
              <i className={`codicon codicon-${c.icon}`} />
              {c.useBadge && <ActivityBadge use={c.useBadge} />}
            </button>
          )
        })}
      </div>
      <div className="activitybar-bottom">
        <ManageButton>
          <i className="codicon codicon-settings-gear" />
        </ManageButton>
      </div>
    </div>
  )
}

/** Пункты меню шестерёнки — как «Управление» в VS Code: настройки, аккаунты, клавиши, оформление, справка. */
function manageItems(): MenuEntry[] {
  return [
    { label: t('Палитра команд…'), command: 'workbench.showCommands' },
    { separator: true },
    { label: t('Настройки'), command: 'workbench.openSettings' },
    { label: t('Аккаунты и подписки'), command: 'accounts.open' },
    // команда модуля «Статистика»: модуль выключен — пункта нет
    ...(getCommand('stats.open') ? [{ label: t('Статистика'), command: 'stats.open' }] : []),
    { label: t('Горячие клавиши'), command: 'workbench.openKeybindings' },
    { separator: true },
    { label: t('Стиль оформления…'), command: 'workbench.pickStyle' },
    { label: t('Цветовая тема…'), command: 'workbench.pickTheme' },
    { label: 'Язык интерфейса… / Interface language…', command: 'workbench.pickLanguage' }, // i18n-ignore
    { separator: true },
    { label: t('О программе'), command: 'app.about' },
  ]
}

/**
 * Шестерёнка: меню «Управление» (с 20.10.2026 «Аккаунты» живут здесь — седьмой раздел «Агенты» не помещался в строку
 * при ширине 280 px). Щелчок открывает и закрывает меню; Enter, пробел или стрелка вниз — меню с фокусом на первом пункте.
 */
function ManageButton({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const show = (focusFirst: boolean) => {
    if (!ref.current) return
    setOpen(true)
    showAnchoredMenu(ref.current, manageItems(), { align: 'end', focusFirst, onClose: () => setOpen(false) })
  }
  const toggle = (focusFirst: boolean) => (open ? useContextMenu.getState().hide() : show(focusFirst))
  return (
    <button
      ref={ref}
      className="activity-item activity-manage"
      title={t('Управление')}
      aria-label={t('Управление')}
      aria-haspopup="menu"
      aria-expanded={open}
      onClick={(e) => toggle(e.detail === 0)}
      onKeyDown={(e) => {
        if (e.key === 'ArrowDown') {
          e.preventDefault()
          if (!open) show(true)
        }
      }}
    >
      {children}
    </button>
  )
}

export function SideBar() {
  const activeContainer = useLayout((s) => s.activeContainer)
  useApp((s) => s.settings?.modules)
  const c = getViewContainer(activeContainer) ?? viewContainers()[0]
  if (!c) return null
  const View = c.component
  return (
    <div className="sidebar">
      <ActivityBar />
      <div className="sidebar-title">
        <span>{c.title}</span>
        <div className="spacer" />
        <SectionsMenuButton scope={c.id} />
      </div>
      <div className="sidebar-body">
        <ErrorBoundary key={c.id} name={c.title}>
          <SectionsScope.Provider value={c.id}>
            <View />
          </SectionsScope.Provider>
        </ErrorBoundary>
      </div>
    </div>
  )
}

export function SecondarySideBar() {
  return (
    <div className="sidebar secondary">
      <div className="sidebar-title">
        <span>{t('АГЕНТ')}</span>
        <div className="spacer" />
        <SectionsMenuButton scope="agent" />
      </div>
      <div className="sidebar-body">
        <ErrorBoundary name={t('Агент')}>
          <SectionsScope.Provider value="agent">
            <AgentView />
          </SectionsScope.Provider>
        </ErrorBoundary>
      </div>
    </div>
  )
}

function ProblemsList() {
  // селектор zustand должен возвращать стабильную ссылку — новый массив на каждый вызов зацикливает рендер
  const bySource = useProblems((s) => s.bySource)
  const problems = useMemo(() => Object.values(bySource).flat(), [bySource])
  if (problems.length === 0) return <div className="muted small pad">{t('Проблем не обнаружено')}</div>
  return (
    <div>
      {problems.map((p, i) => (
        <div key={i} className="problem-row" title={p.file} onClick={() => (p.run ? p.run() : p.file && openFileAt(p.file, p.line))}>
          <i className={`codicon codicon-${p.severity}`} />
          <span>
            <b>{p.label}</b> — {p.message}
          </span>
          <span className="muted small">{p.source === 'skills' ? t('скилы') : p.source}</span>
        </div>
      ))}
    </div>
  )
}

export function BottomPanel() {
  const { panelTab, set } = useLayout()
  const log = useNotify((s) => s.log)
  const problemCount = useProblems((s) => Object.values(s.bySource).reduce((n, l) => n + l.length, 0))
  const tabs = [
    { id: 'output', label: t('Вывод') },
    { id: 'problems', label: problemCount ? t('Проблемы {n}', { n: problemCount }) : t('Проблемы') },
  ]
  return (
    <div className="panel">
      <div className="panel-tabs">
        {tabs.map((tab) => (
          <button key={tab.id} className={`panel-tab${panelTab === tab.id ? ' active' : ''}`} onClick={() => set({ panelTab: tab.id })}>
            {tab.label}
          </button>
        ))}
        <div className="spacer" />
        <button className="icon-btn" title={t('Скрыть панель ({key})', { key: formatKey('mod+j') })} onClick={() => set({ panelVisible: false })}>
          <i className="codicon codicon-close" />
        </button>
      </div>
      <div className="panel-body scroll-y">
        {panelTab === 'output' &&
          (log.length === 0 ? (
            <div className="muted small pad">{t('Сообщений пока нет')}</div>
          ) : (
            <div className="output-log">
              {log.map((n) => (
                <div key={n.id} className={`output-line ${n.level}`}>
                  <span className="muted">{new Date(n.ts).toLocaleTimeString(locale())}</span> {n.text}
                </div>
              ))}
            </div>
          ))}
        {panelTab === 'problems' && (
          <ErrorBoundary name={t('Проблемы')}>
            <ProblemsList />
          </ErrorBoundary>
        )}
      </div>
    </div>
  )
}

/** Текст с значками в синтаксисе VS Code: «$(warning) 2». */
function withIcons(text: string) {
  const parts = text.split(/\$\(([\w-]+(?:~spin)?)\)/)
  return parts.map((part, i) => {
    if (i % 2 === 0) return part ? <span key={i}>{part}</span> : null
    const [name, spin] = part.split('~')
    return <i key={i} className={`codicon codicon-${name}${spin ? ' codicon-modifier-spin' : ''}`} />
  })
}

function StatusEntry({ item }: { item: StatusItem }) {
  return (
    <button
      className={`status-item ${item.kind ?? 'normal'}`}
      title={item.tooltip}
      disabled={!item.command}
      onClick={() => item.command && void executeCommand(item.command, item.args)}
    >
      {item.icon && <i className={`codicon codicon-${item.icon}`} />}
      {item.text && (item.text.includes('$(') ? withIcons(item.text) : <span>{item.text}</span>)}
    </button>
  )
}

export function StatusBar() {
  const items = useStatus((s) => s.items)
  const chord = useStatus((s) => s.chord)
  const all = Object.values(items)
  const left = all.filter((i) => i.alignment === 'left').sort((a, b) => b.priority - a.priority)
  const right = all.filter((i) => i.alignment === 'right').sort((a, b) => a.priority - b.priority)
  return (
    <div className="statusbar">
      <div className="status-left">
        {left.map((i) => (
          <StatusEntry key={i.id} item={i} />
        ))}
        {chord && <span className="status-item">{t('({key}) нажато. Ожидание второй клавиши…', { key: formatKey(chord) })}</span>}
      </div>
      <div className="status-right">
        {right.map((i) => (
          <StatusEntry key={i.id} item={i} />
        ))}
      </div>
    </div>
  )
}

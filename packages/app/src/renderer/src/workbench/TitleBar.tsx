import { useEffect, useRef, useState } from 'react'
import { t } from '@efpat/shared/i18n'
import { executeCommand, getCommand } from '../commands/registry'
import { formatKey, keybindingFor } from '../commands/keybindings'
import { useApp } from '../state/app'
import { useLayout } from '../state/layout'
import { isMac } from '../platform'

interface MenuItem {
  label?: string
  command?: string
  args?: unknown
  separator?: true
}

const MENUS: { id: string; label: string; items: MenuItem[] }[] = [
  {
    id: 'file',
    label: t('Файл'),
    items: [
      { label: t('Новый чат'), command: 'chat.new' },
      { separator: true },
      { label: t('Открыть папку…'), command: 'workspace.openFolder' },
      { label: t('Добавить папку в рабочую область…'), command: 'workspace.addFolder' },
      { label: t('Открыть недавнюю…'), command: 'workspace.openRecent' },
      { label: t('Закрыть рабочую область'), command: 'workspace.close' },
      { separator: true },
      { label: t('Сохранить'), command: 'editor.save' },
      { label: t('Сохранить всё'), command: 'editor.saveAll' },
      { separator: true },
      { label: t('Закрыть вкладку'), command: 'editor.close' },
      { label: t('Настройки'), command: 'workbench.openSettings' },
      { separator: true },
      { label: t('Выход'), command: 'app.quit' },
    ],
  },
  {
    id: 'edit',
    label: t('Правка'),
    items: [
      { label: t('Отменить'), command: 'edit.undo' },
      { label: t('Вернуть'), command: 'edit.redo' },
      { separator: true },
      { label: t('Вырезать'), command: 'edit.cut' },
      { label: t('Копировать'), command: 'edit.copy' },
      { label: t('Вставить'), command: 'edit.paste' },
      { label: t('Выделить всё'), command: 'edit.selectAll' },
      { separator: true },
      { label: t('Найти в истории…'), command: 'search.open' },
    ],
  },
  {
    id: 'view',
    label: t('Вид'),
    items: [
      { label: t('Палитра команд…'), command: 'workbench.showCommands' },
      { separator: true },
      { label: t('Проводник'), command: 'workbench.view.explorer' },
      { label: t('Чаты и история'), command: 'workbench.view.chats' },
      { label: 'Git', command: 'workbench.view.git' },
      { label: t('Скилы'), command: 'workbench.view.skills' },
      { separator: true },
      { label: t('Боковая панель'), command: 'workbench.toggleSidebar' },
      { label: t('Панель агента'), command: 'workbench.toggleSecondarySidebar' },
      { label: t('Нижняя панель'), command: 'workbench.togglePanel' },
      { separator: true },
      { label: t('Тема…'), command: 'workbench.pickTheme' },
      { label: t('Стиль оформления…'), command: 'workbench.pickStyle' },
      { label: t('Увеличить'), command: 'window.zoomIn' },
      { label: t('Уменьшить'), command: 'window.zoomOut' },
      { label: t('Сбросить масштаб'), command: 'window.zoomReset' },
      { separator: true },
      { label: t('Перезагрузить окно'), command: 'window.reload' },
      { label: t('Инструменты разработчика'), command: 'window.toggleDevTools' },
    ],
  },
  {
    id: 'go',
    label: t('Перейти'),
    items: [
      { label: t('Перейти к файлу…'), command: 'workbench.quickOpen' },
      { label: t('Следующая вкладка'), command: 'editor.nextInGroup' },
      { label: t('Предыдущая вкладка'), command: 'editor.previousInGroup' },
      { label: t('Повторно открыть закрытую'), command: 'editor.reopenClosed' },
    ],
  },
  {
    id: 'terminal',
    label: t('Терминал'),
    items: [
      { label: t('Новый терминал'), command: 'terminal.new' },
      { label: t('Новый терминал в папке…'), command: 'terminal.newInFolder' },
      { label: t('Завершить процесс терминала'), command: 'terminal.kill' },
      { separator: true },
      { label: isMac() ? t('Открыть Терминал macOS в папке рабочей области') : t('Открыть Windows Terminal в папке рабочей области'), command: 'workspace.openTerminal' },
    ],
  },
  {
    id: 'help',
    label: t('Справка'),
    items: [
      { label: t('Руководство'), command: 'help.guide' },
      { label: t('Что нового'), command: 'help.whatsNew' },
      { label: t('Добро пожаловать'), command: 'workbench.openWelcome' },
      { label: t('Горячие клавиши'), command: 'workbench.openKeybindings' },
      { separator: true },
      { label: t('Открыть папку журналов'), command: 'app.openLogs' },
      { label: t('О программе'), command: 'app.about' },
    ],
  },
]

/** Лупа с воронкой внутри линзы — «поиск с фильтрами»; в codicons такого значка нет. */
function SearchFilterIcon() {
  return (
    <svg className="search-filter-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="6.5" cy="6.5" r="5" />
      <path d="M10.2 10.2l4.1 4.1" strokeWidth="1.4" />
      <path d="M3.9 4.2h5.2L7.3 6.6v2.3l-1.5-.8V6.6z" fill="currentColor" stroke="none" />
    </svg>
  )
}

function MenuDropdown({ items, onClose }: { items: MenuItem[]; onClose: () => void }) {
  const user = useApp((s) => s.settings?.keybindings ?? [])
  return (
    <div className="menu-dropdown" role="menu">
      {items.map((it, i) =>
        it.separator ? (
          <div key={i} className="menu-sep" />
        ) : (
          (() => {
            const cmd = it.command ? getCommand(it.command) : undefined
            const enabled = !!cmd && (!cmd.when || cmd.when())
            const key = it.command ? keybindingFor(it.command, user) : undefined
            return (
              <button
                key={i}
                role="menuitem"
                className="menu-item"
                disabled={!enabled}
                onClick={() => {
                  onClose()
                  if (it.command) void executeCommand(it.command, it.args)
                }}
              >
                <span>{it.label}</span>
                {key && <span className="menu-key">{formatKey(key)}</span>}
              </button>
            )
          })()
        ),
      )}
    </div>
  )
}

export function TitleBar() {
  const [open, setOpen] = useState<string | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const workspace = useApp((s) => s.workspace)
  const layout = useLayout()

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(null)
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(null)
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div className="titlebar">
      <div className="titlebar-left" ref={ref}>
        <div className="titlebar-icon" />
        {MENUS.map((m) => (
          <div key={m.id} className="menu-root">
            <button
              className={`menu-title${open === m.id ? ' open' : ''}`}
              onClick={() => setOpen(open === m.id ? null : m.id)}
              onMouseEnter={() => open && setOpen(m.id)}
            >
              {m.label}
            </button>
            {open === m.id && <MenuDropdown items={m.items} onClose={() => setOpen(null)} />}
          </div>
        ))}
      </div>
      <div className="titlebar-center">
        {/* обёртка держит плашку ровно по центру, кнопка поиска по истории — сбоку от неё */}
        <div className="command-center-wrap">
          <button className="command-center" onClick={() => void executeCommand('workbench.quickOpen')} title={t('Перейти к файлу, команде или истории ({key})', { key: formatKey('mod+p') })}>
            <i className="codicon codicon-search" />
            <span>{workspace?.folders.length ? workspace.name : 'AI Code Lab'}</span>
          </button>
          <button
            className="icon-btn titlebar-search"
            title={t('Поиск по истории ({key})', { key: formatKey('mod+shift+f') })}
            aria-label={t('Поиск по истории ({key})', { key: formatKey('mod+shift+f') })}
            onClick={() => void executeCommand('search.open')}
          >
            <SearchFilterIcon />
          </button>
        </div>
      </div>
      <div className="titlebar-right">
        <button className={`icon-btn${layout.sidebarVisible ? ' on' : ''}`} title={t('Боковая панель ({key})', { key: formatKey('mod+b') })} onClick={() => void executeCommand('workbench.toggleSidebar')}>
          <i className={`codicon codicon-layout-sidebar-left${layout.sidebarVisible ? '' : '-off'}`} />
        </button>
        <button className={`icon-btn${layout.panelVisible ? ' on' : ''}`} title={t('Нижняя панель ({key})', { key: formatKey('mod+j') })} onClick={() => void executeCommand('workbench.togglePanel')}>
          <i className={`codicon codicon-layout-panel${layout.panelVisible ? '' : '-off'}`} />
        </button>
        <button
          className={`icon-btn${layout.secondaryVisible ? ' on' : ''}`}
          title={t('Панель агента ({key})', { key: formatKey('mod+alt+b') })}
          onClick={() => void executeCommand('workbench.toggleSecondarySidebar')}
        >
          <i className={`codicon codicon-layout-sidebar-right${layout.secondaryVisible ? '' : '-off'}`} />
        </button>
      </div>
    </div>
  )
}

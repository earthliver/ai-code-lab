import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as RKeyboardEvent } from 'react'
import { create } from 'zustand'
import { executeCommand, getCommand } from '../commands/registry'
import { formatKey, keybindingFor } from '../commands/keybindings'
import { useApp } from '../state/app'

export interface MenuEntry {
  label?: string
  /** подсказка пункта: что произойдёт, если название само этого не говорит */
  hint?: string
  icon?: string
  keybinding?: string
  disabled?: boolean
  separator?: true
  run?: () => void
  /** пункт-флажок (фильтры): отмечен ли */
  checked?: boolean
  /** команда: клавиша из привязок, недоступная по when() — серая; выполняется, если нет run */
  command?: string
}

export interface MenuOptions {
  /** кнопка, открывшая меню: щелчок по ней закрывает меню, а не открывает заново; фокус возвращается к ней */
  anchor?: HTMLElement
  /** 'end' — правый край меню по правому краю якоря */
  align?: 'start' | 'end'
  /** открыто с клавиатуры — фокус на первый пункт */
  focusFirst?: boolean
  onClose?: () => void
}

interface ContextMenuState {
  menu: { x: number; y: number; items: MenuEntry[]; opts: MenuOptions } | null
  show: (x: number, y: number, items: MenuEntry[], opts?: MenuOptions) => void
  hide: () => void
}

export const useContextMenu = create<ContextMenuState>((set, get) => ({
  menu: null,
  show: (x, y, items, opts = {}) => set({ menu: { x, y, items, opts } }),
  hide: () => {
    const m = get().menu
    if (!m) return
    set({ menu: null })
    m.opts.onClose?.()
  },
}))

export function showContextMenu(e: { clientX: number; clientY: number; preventDefault(): void }, items: MenuEntry[]): void {
  e.preventDefault()
  useContextMenu.getState().show(e.clientX, e.clientY, items)
}

/** Меню кнопки (шестерёнка и т. п.): под кнопкой, щелчок по ней же закрывает. */
export function showAnchoredMenu(anchor: HTMLElement, items: MenuEntry[], opts: Omit<MenuOptions, 'anchor'> = {}): void {
  const r = anchor.getBoundingClientRect()
  useContextMenu.getState().show(opts.align === 'end' ? r.right : r.left, r.bottom + 2, items, { ...opts, anchor })
}

const NO_BINDINGS: never[] = []

/** Пункт доступен: не выключен и его команда (если есть) зарегистрирована и разрешена when(). */
function enabled(it: MenuEntry): boolean {
  if (it.disabled) return false
  if (!it.command) return true
  const cmd = getCommand(it.command)
  return !!cmd && (!cmd.when || cmd.when())
}

export function ContextMenuHost() {
  const { menu, hide } = useContextMenu()
  // постоянная пустышка: новый [] на каждый вызов селектора зациклил бы перерисовку (React #185)
  const user = useApp((s) => s.settings?.keybindings ?? NO_BINDINGS)
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ x: 0, y: 0 })

  useLayoutEffect(() => {
    if (!menu || !ref.current) return
    const r = ref.current.getBoundingClientRect()
    const x = menu.opts.align === 'end' ? menu.x - r.width : menu.x
    setPos({
      x: Math.max(4, Math.min(x, window.innerWidth - r.width - 4)),
      y: Math.min(menu.y, window.innerHeight - r.height - 4),
    })
    if (menu.opts.focusFirst) ref.current.querySelector<HTMLButtonElement>('.menu-item:not(:disabled)')?.focus()
  }, [menu])

  useEffect(() => {
    if (!menu) return
    const anchor = menu.opts.anchor
    // щелчок по якорю закрывает меню его же обработчиком — иначе меню закрылось бы и тут же открылось снова
    const close = (e: Event) => {
      if (anchor && e.target instanceof Node && anchor.contains(e.target)) return
      hide()
    }
    const onBlur = () => hide()
    window.addEventListener('mousedown', close)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('mousedown', close)
      window.removeEventListener('blur', onBlur)
    }
  }, [menu, hide])

  // Esc на окне — и когда фокус не в меню (открыто мышью)
  useEffect(() => {
    if (!menu) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      const anchor = menu.opts.anchor
      hide()
      anchor?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [menu, hide])

  if (!menu) return null

  const closeAndReturn = () => {
    const anchor = menu.opts.anchor
    hide()
    anchor?.focus()
  }
  const activate = (it: MenuEntry) => {
    hide()
    if (it.run) it.run()
    else if (it.command) void executeCommand(it.command)
  }
  // стрелки, Home/End — по доступным пунктам; Tab закрывает (как в меню Windows)
  const onKeyDown = (e: RKeyboardEvent<HTMLDivElement>) => {
    const items = [...(ref.current?.querySelectorAll<HTMLButtonElement>('.menu-item:not(:disabled)') ?? [])]
    if (!items.length) return
    const i = items.indexOf(document.activeElement as HTMLButtonElement)
    const go = (n: number) => {
      e.preventDefault()
      items[(n + items.length) % items.length]?.focus()
    }
    if (e.key === 'ArrowDown') go(i + 1)
    else if (e.key === 'ArrowUp') go(i < 0 ? items.length - 1 : i - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(items.length - 1)
    else if (e.key === 'Tab') {
      e.preventDefault()
      closeAndReturn()
    }
  }

  return (
    <div
      ref={ref}
      className="menu-dropdown context-menu"
      role="menu"
      style={{ left: pos.x, top: pos.y }}
      onMouseDown={(e) => e.stopPropagation()}
      onKeyDown={onKeyDown}
    >
      {menu.items.map((it, i) => {
        if (it.separator) return <div key={i} className="menu-sep" role="separator" />
        const key = it.keybinding ?? (it.command ? keybindingFor(it.command, user) : undefined)
        return (
          <button
            key={i}
            className={`menu-item${it.checked !== undefined ? ' checkable' : ''}`}
            role={it.checked !== undefined ? 'menuitemcheckbox' : 'menuitem'}
            aria-checked={it.checked}
            title={it.hint}
            disabled={!enabled(it)}
            onClick={() => activate(it)}
          >
            {it.checked !== undefined && <i className={`codicon codicon-${it.checked ? 'check' : 'blank'} menu-check`} />}
            <span>{it.label}</span>
            {key && <span className="menu-key">{it.keybinding ?? formatKey(key)}</span>}
          </button>
        )
      })}
    </div>
  )
}

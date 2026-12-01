// «Спросить ИИ» над выделением в HTML-области (просмотр Markdown, лента чата и транскрипта): источник выделения вкладки,
// кнопка над выделением и меню правой кнопки. Monaco — своё (`monaco.ts`).
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { t } from '@efpat/shared/i18n'
import { useApp } from '../state/app'
import { useModuleOn } from '../modules/registry'
import { showContextMenu } from '../workbench/ContextMenu'
import type { AnySelection } from './prompt'
import { registerSelectionSource } from './registry'
import { askAboutSelection, selectionMenu } from './ask'
import { formatKey } from '../commands/keybindings'

export interface AskOverlay {
  onMouseUp: () => void
  onKeyUp: (e: React.KeyboardEvent) => void
  onContextMenu: (e: React.MouseEvent) => void
  /** кнопка над выделением — положить внутрь `scroller` (у него `position: relative`): едет вместе с текстом */
  button: ReactNode
}

/**
 * `scroller` — прокручиваемая область, `get` — выделение в ней (null — нет или вне её), `panelId` — вкладка для Ctrl+I.
 * `get` берётся свежим на каждый вызов: параметры вкладки (заголовок чата) меняются.
 */
export function useAskOverlay(scroller: RefObject<HTMLElement | null>, get: () => AnySelection | null, panelId?: string): AskOverlay {
  const getRef = useRef(get)
  getRef.current = get
  const [at, setAt] = useState<{ top: number; left: number } | null>(null)
  // модуль выключен — ни источника для Ctrl+I, ни меню, ни кнопки (хуки вызываются всё равно: порядок хуков постоянный)
  const enabled = useModuleOn('selection')
  const on = useApp((s) => s.settings?.editor.selectionAiButton !== false) && enabled

  useEffect(() => {
    if (!panelId || !enabled) return
    return registerSelectionSource(panelId, () => getRef.current())
  }, [panelId, enabled])

  // выделение снято или ушло из области — кнопка прячется
  useEffect(() => {
    if (!at) return
    const onChange = () => {
      if (!getRef.current()) setAt(null)
    }
    document.addEventListener('selectionchange', onChange)
    return () => document.removeEventListener('selectionchange', onChange)
  }, [at])

  const place = () => {
    const box = scroller.current
    const sel = window.getSelection()
    if (!on || !box || !sel?.rangeCount || !getRef.current()) return setAt(null)
    const r = sel.getRangeAt(0).getBoundingClientRect()
    const b = box.getBoundingClientRect()
    setAt({ top: Math.max(4, r.top - b.top + box.scrollTop - 34), left: Math.max(4, r.left - b.left + box.scrollLeft) })
  }

  const onContextMenu = (e: React.MouseEvent) => {
    if (!enabled) return
    const s = getRef.current()
    if (s) showContextMenu(e, selectionMenu(s))
  }

  const button = at && on ? (
    <button
      type="button"
      className="ask-ai-btn floating"
      style={{ top: at.top, left: at.left }}
      title={t('Спросить ИИ о выделенном ({key})', { key: formatKey('mod+i') })}
      // нажатие не уводит фокус и не снимает выделение
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        setAt(null)
        askAboutSelection(getRef.current())
      }}
    >
      <i className="codicon codicon-sparkle" />
      <span>{t('Спросить ИИ')}</span>
      <span className="ask-ai-kbd">Ctrl+I</span>
    </button>
  ) : null

  return { onMouseUp: () => window.setTimeout(place, 0), onKeyUp: (e) => e.shiftKey && place(), onContextMenu, button }
}

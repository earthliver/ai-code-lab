import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as RPointerEvent, type ReactNode } from 'react'
import { t } from '@efpat/shared/i18n'
import { useLayout } from '../state/layout'
import { useSections } from '../state/sections'
import { showAnchoredMenu, showContextMenu, useContextMenu, type MenuEntry } from '../workbench/ContextMenu'

/** Панель, в которой нарисованы разделы: по ней меню «Разделы панели» собирает свой список. */
export const SectionsScope = createContext('')

/** Название раздела в меню — без счётчика после « · » («Открытые чаты · 3»). */
const menuTitle = (title: string) => title.replace(/\s·\s.*$/, '')

/** Меню «Разделы панели»: галочка — раздел показан, щелчок прячет или возвращает его. */
function sectionsMenu(scope: string): MenuEntry[] {
  const { known, hidden, setHidden } = useSections.getState()
  return known
    .filter((k) => k.scope === scope)
    .map((k) => {
      const shown = !hidden.includes(k.id)
      return { label: menuTitle(k.title), checked: shown, run: () => setHidden(k.id, shown) }
    })
}

/** Кнопка «…» в заголовке боковой панели: какие разделы показывать. Разделов на панели нет — нет и кнопки. */
export function SectionsMenuButton({ scope }: { scope: string }) {
  const any = useSections((s) => s.known.some((k) => k.scope === scope))
  const ref = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  if (!any) return null
  const toggle = (focusFirst: boolean) => {
    if (open) return useContextMenu.getState().hide()
    if (!ref.current) return
    setOpen(true)
    showAnchoredMenu(ref.current, sectionsMenu(scope), { align: 'end', focusFirst, onClose: () => setOpen(false) })
  }
  return (
    <button
      ref={ref}
      className="icon-btn sidebar-sections"
      title={t('Разделы панели: показать или скрыть')}
      aria-label={t('Разделы панели: показать или скрыть')}
      aria-haspopup="menu"
      aria-expanded={open}
      onClick={(e) => toggle(e.detail === 0)}
    >
      <i className="codicon codicon-ellipsis" />
    </button>
  )
}

/** самый низкий раздел, который можно задать перетаскиванием (заголовок + две строки) */
const MIN_SECTION = 66
/** растягиваемому разделу («Сессии») оставляем не меньше */
const MIN_GROW = 120

/**
 * Какой раздел меняет высоту при перетаскивании границы над `cur`: верхний, если он развёрнут и не растягивается
 * (тянем вниз — растёт); иначе сам `cur` (тянем вниз — сжимается). Растягиваемый раздел берёт остаток места.
 */
function sashTarget(cur: HTMLElement): { el: HTMLElement; sign: 1 | -1 } | null {
  const prev = cur.previousElementSibling as HTMLElement | null
  if (!prev?.classList.contains('section')) return null
  const resizable = (el: HTMLElement) => !el.classList.contains('collapsed') && !el.classList.contains('grow') && !!el.dataset.section
  if (resizable(prev)) return { el: prev, sign: 1 }
  if (resizable(cur)) return { el: cur, sign: -1 }
  return null
}

/** Сворачиваемая секция боковой панели, как «Открытые редакторы» в VS Code; граница с верхней — перетаскивается. */
export function Section(props: { id: string; title: string; actions?: ReactNode; children: ReactNode; grow?: boolean }) {
  const scope = useContext(SectionsScope)
  // подписка на весь список, а не на свой флаг: скрыли соседа сверху — этому разделу надо перерисоваться и убрать границу
  const hidden = useSections((s) => s.hidden).includes(props.id)
  // раздел сообщает о себе и скрытым: иначе вернуть его из меню было бы нечем
  useEffect(() => {
    useSections.getState().mount({ scope, id: props.id, title: props.title })
  }, [scope, props.id, props.title])
  useEffect(() => () => useSections.getState().unmount(props.id), [props.id])
  const collapsed = useLayout((s) => !!s.collapsed[props.id])
  const toggle = useLayout((s) => s.toggleSection)
  const size = useLayout((s) => s.sectionSizes?.[props.id])
  const root = useRef<HTMLDivElement>(null)
  const drag = useRef<{ y: number; h: number; room: number; el: HTMLElement; sign: 1 | -1 } | null>(null)
  // граница есть, только если сверху тоже раздел (а не кнопки и фильтр панели)
  const [hasPrev, setHasPrev] = useState(false)
  useLayoutEffect(() => {
    const prev = !!root.current?.previousElementSibling?.classList.contains('section')
    if (prev !== hasPrev) setHasPrev(prev)
  })

  const sized = size != null && !collapsed && !props.grow
  const style: CSSProperties | undefined = sized ? { height: size } : undefined

  const onDown = (e: RPointerEvent<HTMLDivElement>) => {
    const target = root.current && sashTarget(root.current)
    if (!target || e.button !== 0) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    // растёт — за счёт растягиваемого раздела (до его min-height из стилей, иначе MIN_GROW), без него — до низа панели;
    // запас больше — лишнее сжимало бы соседние разделы
    const grow = target.el.parentElement?.querySelector<HTMLElement>(':scope > .section.grow')
    const minGrow = grow ? parseFloat(getComputedStyle(grow).minHeight) || MIN_GROW : 0
    const room = grow ? grow.getBoundingClientRect().height - minGrow : (target.el.parentElement?.clientHeight ?? 600)
    drag.current = { y: e.clientY, h: target.el.getBoundingClientRect().height, room: Math.max(0, room), ...target }
    document.body.classList.add('resizing-y')
  }
  const onMove = (e: RPointerEvent<HTMLDivElement>) => {
    const d = drag.current
    if (!d) return
    const delta = (e.clientY - d.y) * d.sign
    const next = Math.round(Math.max(MIN_SECTION, d.h + Math.min(delta, d.room)))
    useLayout.getState().setSectionSize(d.el.dataset.section!, next)
  }
  const onUp = (e: RPointerEvent<HTMLDivElement>) => {
    drag.current = null
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    document.body.classList.remove('resizing-y')
  }
  // двойной щелчок — высота снова по содержимому
  const onReset = () => {
    const target = root.current && sashTarget(root.current)
    if (target) useLayout.getState().setSectionSize(target.el.dataset.section!, null)
  }

  if (hidden) return null

  return (
    <div
      ref={root}
      data-section={props.id}
      className={`section${collapsed ? ' collapsed' : ''}${props.grow && !collapsed ? ' grow' : ''}${sized ? ' sized' : ''}`}
      style={style}
    >
      {hasPrev && (
        <div
          className="section-sash"
          title={t('Перетащите, чтобы изменить высоту; двойной щелчок — по содержимому')}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          onDoubleClick={onReset}
        />
      )}
      <div className="section-header" onClick={() => toggle(props.id)} onContextMenu={(e) => showContextMenu(e, sectionsMenu(scope))}>
        <i className={`codicon codicon-chevron-${collapsed ? 'right' : 'down'}`} />
        <span className="section-title">{props.title}</span>
        {props.actions && (
          <div className="section-actions" onClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}>
            {props.actions}
          </div>
        )}
      </div>
      {!collapsed && <div className="section-body">{props.children}</div>}
    </div>
  )
}

export function Placeholder({ icon, title, text }: { icon: string; title: string; text: string }) {
  return (
    <div className="placeholder">
      <i className={`codicon codicon-${icon}`} />
      <div className="placeholder-title">{title}</div>
      <div className="muted small">{text}</div>
    </div>
  )
}

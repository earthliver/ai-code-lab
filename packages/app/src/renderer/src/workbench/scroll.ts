/**
 * Прокрутить к элементу только его ближайший прокручиваемый контейнер — элемент встаёт вверху (с отступом).
 * Не `scrollIntoView`: тот двигает и всех предков, в том числе контейнеры dockview с `overflow: hidden` — после
 * щелчка по «Источникам данных» раскладка вкладок уезжала и оставалась сдвинутой (20.10.2026).
 */
export function scrollToTop(el: Element, opts: { offset?: number; smooth?: boolean } = {}): void {
  const box = scrollParent(el)
  if (!box) return
  const top = box.scrollTop + el.getBoundingClientRect().top - box.getBoundingClientRect().top - (opts.offset ?? 0)
  box.scrollTo({ top: Math.max(0, top), behavior: opts.smooth === false ? 'auto' : 'smooth' })
}

/** ближайший предок, который сам прокручивается (overflow auto/scroll и есть что прокручивать) */
function scrollParent(el: Element): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY
    if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight) return p
  }
  return null
}

/** контейнеры раскладки окна и dockview: overflow hidden, своей прокрутки у них нет */
const LAYOUT =
  '.workbench, .wb-body, .wb-center, .wb-editors, .wb-panel, .wb-sidebar, .wb-secondary, .dv-dockview, .dv-grid-view, .dv-branch-node, .dv-split-view-container, .dv-view-container, .dv-view, .dv-groupview, .dv-content-container'

/**
 * Контейнеры раскладки не прокручиваются никогда: прокрутило — сразу обратно в ноль (как в VS Code, #55456).
 * Их двигают `scrollIntoView` и `focus()` частично скрытого элемента — раскладка уезжала и так и оставалась.
 */
export function pinLayoutScroll(): void {
  document.addEventListener(
    'scroll',
    (e) => {
      const el = e.target
      if (!(el instanceof HTMLElement) || (!el.scrollTop && !el.scrollLeft) || !el.matches(LAYOUT)) return
      // только по оси, где прокрутки быть не должно: сам себя прокручивающий контейнер не трогаем
      const cs = getComputedStyle(el)
      const fixed = (v: string) => v === 'hidden' || v === 'clip'
      if (el.scrollTop && fixed(cs.overflowY)) el.scrollTop = 0
      if (el.scrollLeft && fixed(cs.overflowX)) el.scrollLeft = 0
    },
    true,
  )
}

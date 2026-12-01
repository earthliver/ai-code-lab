// Где рисовать подсказку (workbench/tooltips.ts): чистая арифметика, без окна — чтобы её можно было проверить тестом.

export interface Box {
  left: number
  top: number
  width: number
  height: number
}

export interface Point {
  x: number
  y: number
}

/** отступ подсказки от края окна */
const MARGIN = 8
/** зазор между элементом и подсказкой */
const GAP = 6
/** элемент не больше этого — подсказка встаёт под ним по центру; крупнее (строка списка, вкладка-документ) — у указателя */
const ANCHOR_MAX_W = 220
const ANCHOR_MAX_H = 60

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(v, max))

/**
 * Левый верхний угол подсказки. Небольшой элемент (кнопка, значок, вкладка) — под ним по центру, не помещается —
 * над ним. Крупный — ниже и правее указателя, не помещается — выше. В любом случае подсказка целиком в окне.
 */
export function placeTip(target: Box, tip: { width: number; height: number }, viewport: { width: number; height: number }, pointer: Point | null): Point {
  const maxX = Math.max(MARGIN, viewport.width - tip.width - MARGIN)
  const maxY = Math.max(MARGIN, viewport.height - tip.height - MARGIN)
  const small = target.width <= ANCHOR_MAX_W && target.height <= ANCHOR_MAX_H
  if (small || !pointer) {
    const below = target.top + target.height + GAP
    const above = target.top - tip.height - GAP
    const y = below + tip.height <= viewport.height - MARGIN ? below : above >= MARGIN ? above : maxY
    return { x: clamp(target.left + target.width / 2 - tip.width / 2, MARGIN, maxX), y: clamp(y, MARGIN, maxY) }
  }
  const below = pointer.y + 18
  const above = pointer.y - tip.height - 10
  const y = below + tip.height <= viewport.height - MARGIN ? below : above >= MARGIN ? above : maxY
  return { x: clamp(pointer.x + 12, MARGIN, maxX), y: clamp(y, MARGIN, maxY) }
}

/**
 * Подсказка пункта меню — сбоку от меню, на высоте пункта: под указателем она закрывала бы следующие пункты.
 * Справа от меню, не помещается — слева; не помещается нигде — null (тогда как у обычного крупного элемента).
 */
export function placeBeside(container: Box, item: Box, tip: { width: number; height: number }, viewport: { width: number; height: number }): Point | null {
  const y = clamp(item.top, MARGIN, Math.max(MARGIN, viewport.height - tip.height - MARGIN))
  const right = container.left + container.width + GAP
  if (right + tip.width <= viewport.width - MARGIN) return { x: right, y }
  const left = container.left - tip.width - GAP
  return left >= MARGIN ? { x: left, y } : null
}

/** Текст подсказки: без хвостовых пробелов, длинный (целый запрос в строке ленты) — с многоточием. */
export function tipText(title: string | null | undefined, max = 600): string {
  const s = (title ?? '').trim()
  return s.length > max ? `${s.slice(0, max).trimEnd()}…` : s
}

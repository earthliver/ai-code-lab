import { placeBeside, placeTip, tipText, type Box, type Point } from './tooltipPlace'

/**
 * Подсказки приложения вместо системных (просьба пользователя 25.11.2026: «при наведении на кнопку нужна подсказка,
 * что она делает»). `title` был у кнопок и раньше, но системная подсказка появляется поздно, выглядит чужеродно, и её
 * не замечали — жалоба пришла на кнопки, у которых подсказка была.
 *
 * Источник текста — обычный `title` в разметке: новые кнопки пишутся как раньше. Указатель задержался на элементе —
 * слой показывает свою подсказку в цветах темы и на это время забирает `title` у элемента (иначе следом всплыла бы
 * системная); подсказка скрылась — `title` возвращается на место. Нажали на элемент — подсказки нет, пока указатель с
 * него не уйдёт. С клавиатуры подсказка появляется у элемента в фокусе.
 */

/** сколько указатель должен простоять на элементе */
const SHOW_MS = 300
/** подсказку только что видели — у соседней кнопки она появляется сразу (проход по панели инструментов) */
const WARM_MS = 500
/** на время показа текст лежит здесь; по этому же атрибуту слой узнаёт «свой» элемент без `title` */
const HELD = 'data-app-tip'
/**
 * Области с чужой разметкой: ответ модели, чужой README, описание запроса на слияние (все четыре вставки innerHTML
 * рисуются в `.markdown-body`). Чужой `title` не должен выглядеть как интерфейс приложения (F6) — у него остаётся
 * системная подсказка. Свои кнопки внутри этих областей узнаются по классам, которые санитайзер из чужой разметки
 * вырезает (markdown/render.ts, OWN_CLASS).
 */
const FOREIGN = '.markdown-body'
const OWN_IN_FOREIGN = '.code-copy, .diagram-btn'

let tip: HTMLDivElement | null = null
let hover: HTMLElement | null = null
let shown: HTMLElement | null = null
let muted: HTMLElement | null = null
let timer = 0
let watch = 0
let lastHidden = 0
let pointer: Point | null = null
let byFocus = false
/** `aria-label` показанному элементу поставил слой — снять вместе с подсказкой */
let ownAria = false
let observer: MutationObserver | null = null

/** Ближайший элемент с подсказкой: пустой `title` — «здесь подсказки нет» (так и у системных). */
function titled(node: EventTarget | null): HTMLElement | null {
  const el = node instanceof Element ? node.closest<HTMLElement>(`[title], [${HELD}]`) : null
  if (!el) return null
  if (el.closest(FOREIGN) && !el.matches(OWN_IN_FOREIGN)) return null
  return el.hasAttribute(HELD) || el.getAttribute('title')?.trim() ? el : null
}

function place(el: HTMLElement): void {
  if (!tip) return
  // мерить от левого верхнего угла: у правого края окна подсказка сжалась бы под прежнее место
  tip.style.left = '0px'
  tip.style.top = '0px'
  const box = (d: DOMRect): Box => ({ left: d.left, top: d.top, width: d.width, height: d.height })
  const r = box(el.getBoundingClientRect())
  const size = { width: tip.getBoundingClientRect().width, height: tip.getBoundingClientRect().height }
  const view = { width: window.innerWidth, height: window.innerHeight }
  // пункт меню: подсказка сбоку от меню, иначе она закрыла бы соседние пункты
  const menu = el.closest('[role="menu"]')
  const p = (menu && menu !== el ? placeBeside(box(menu.getBoundingClientRect()), r, size, view) : null) ?? placeTip(r, size, view, byFocus ? null : pointer)
  tip.style.left = `${Math.round(p.x)}px`
  tip.style.top = `${Math.round(p.y)}px`
}

/**
 * Забрать `title` у элемента: текст — в подсказку. Кнопке без подписи он на это время остаётся названием для экранного
 * диктора (`aria-label`), иначе у кнопки-значка название пропало бы вместе с `title`.
 */
function hold(el: HTMLElement): string {
  const text = el.getAttribute('title') ?? ''
  el.setAttribute(HELD, text)
  if (ownAria || (!el.hasAttribute('aria-label') && !(el.textContent ?? '').trim())) {
    el.setAttribute('aria-label', text)
    ownAria = true
  }
  el.removeAttribute('title')
  return text
}

function show(el: HTMLElement): void {
  if (!el.isConnected || !el.getAttribute('title')?.trim()) return
  if (!tip) {
    tip = document.createElement('div')
    tip.className = 'app-tooltip'
    tip.setAttribute('role', 'tooltip')
    document.body.append(tip)
  }
  hide()
  shown = el
  tip.textContent = tipText(hold(el))
  tip.hidden = false
  place(el)
  // разметка сменила `title`, пока подсказка на экране («Копировать» → «Скопировано»): показать новый текст;
  // поставила пустой — подсказки у элемента больше нет. (Убрала свойство совсем — отсюда не видно: атрибута уже
  // нет, изменения не происходит; тогда при скрытии вернётся прежний текст — до следующей перерисовки элемента.)
  observer ??= new MutationObserver(() => {
    if (!shown || !tip || !shown.hasAttribute('title')) return
    if (!shown.getAttribute('title')?.trim()) return hide()
    tip.textContent = tipText(hold(shown))
    place(shown)
  })
  observer.observe(el, { attributes: true, attributeFilter: ['title'] })
  // элемент убрали из разметки или указатель с него ушёл без события (сменилось содержимое под указателем)
  watch = window.setInterval(() => {
    if (!shown) return
    if (!shown.isConnected || (!byFocus && !shown.matches(':hover'))) hide()
  }, 250)
}

function hide(): void {
  window.clearTimeout(timer)
  timer = 0
  if (!shown) return
  const el = shown
  shown = null
  window.clearInterval(watch)
  observer?.disconnect()
  if (tip) tip.hidden = true
  lastHidden = Date.now()
  const text = el.getAttribute(HELD)
  el.removeAttribute(HELD)
  if (ownAria) el.removeAttribute('aria-label')
  ownAria = false
  if (text !== null && el.isConnected && !el.hasAttribute('title')) el.setAttribute('title', text)
}

function arm(el: HTMLElement, focus: boolean): void {
  window.clearTimeout(timer)
  const delay = Date.now() - lastHidden < WARM_MS ? 0 : SHOW_MS
  timer = window.setTimeout(() => {
    timer = 0
    byFocus = focus
    show(el)
  }, delay)
}

function onOver(e: PointerEvent): void {
  if (e.pointerType === 'touch') return
  pointer = { x: e.clientX, y: e.clientY }
  const el = titled(e.target)
  if (el === hover) return
  hover = el
  if (muted && el !== muted) muted = null
  hide()
  // кнопка мыши зажата — что-то тащат (границу панели, вкладку): подсказки по пути не нужны
  if (el && el !== muted && e.buttons === 0) arm(el, false)
}

/** Поставить слой подсказок на окно (один раз, Workbench.boot). */
export function installTooltips(): void {
  const opts = { capture: true, passive: true } as const
  document.addEventListener('pointerover', onOver, opts)
  document.addEventListener(
    'pointermove',
    (e) => {
      pointer = { x: e.clientX, y: e.clientY }
    },
    opts,
  )
  // указатель ушёл за окно
  document.addEventListener(
    'pointerout',
    (e) => {
      if (e.relatedTarget) return
      hover = null
      muted = null
      hide()
    },
    opts,
  )
  // нажали — действие началось, подсказка больше не нужна, пока указатель не уйдёт с элемента
  document.addEventListener(
    'pointerdown',
    () => {
      muted = hover
      hide()
    },
    opts,
  )
  document.addEventListener('keydown', () => hide(), opts)
  // прокрутили то, в чём лежит элемент под указателем, — он уехал. Чужая прокрутка подсказке не мешает: лента чата,
  // пока агент отвечает, прокручивается непрерывно, и подсказки при этом не появлялись бы вовсе
  document.addEventListener(
    'scroll',
    (e) => {
      const el = shown ?? hover
      if (el && e.target instanceof Node && e.target.contains(el)) hide()
    },
    opts,
  )
  window.addEventListener('blur', () => hide())
  // с клавиатуры: подсказка у элемента в фокусе (при щелчке мышью :focus-visible у кнопок не ставится)
  document.addEventListener(
    'focusin',
    (e) => {
      const el = titled(e.target)
      if (el && el === e.target && el.matches(':focus-visible') && !el.matches('input, textarea, select, [contenteditable]')) arm(el, true)
    },
    opts,
  )
  document.addEventListener('focusout', () => byFocus && hide(), opts)
}

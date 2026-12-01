// Цвета автора схемы в тёмной теме — общее для PlantUML и Mermaid (жалобы пользователя 19.11.2026 на «световые
// изъяны»). Тёмная тема движка перекрашивает только свои цвета; заданные в тексте схемы (`box "RTGS" #F4F6F7`,
// `style A fill:#e3f2fd`, `rect rgb(240, 248, 255)`) остаются как есть, а текст на них движок пишет светлым — светлый
// блок с нечитаемыми подписями. Цвета автора приводим к тёмной теме: светлую заливку — в тёмную того же оттенка,
// тёмный текст и линии — в светлые. Цвета движка не трогаем.

export type Rgb = [number, number, number]

export const toRgb = (hex: string): Rgb => [0, 2, 4].map((i) => parseInt(hex.slice(1 + i, 3 + i), 16)) as Rgb
export const toHex = (rgb: Rgb) => `#${rgb.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')}`.toUpperCase()

/** Относительная яркость (WCAG): 0 — чёрный, 1 — белый. */
export function luminance([r, g, b]: Rgb): number {
  const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
}

function toHsl([r, g, b]: Rgb): Rgb {
  const [R, G, B] = [r / 255, g / 255, b / 255]
  const max = Math.max(R, G, B)
  const min = Math.min(R, G, B)
  const l = (max + min) / 2
  if (max === min) return [0, 0, l]
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  const h = max === R ? (G - B) / d + (G < B ? 6 : 0) : max === G ? (B - R) / d + 2 : (R - G) / d + 4
  return [h / 6, s, l]
}

function fromHsl([h, s, l]: Rgb): Rgb {
  if (!s) return [l * 255, l * 255, l * 255]
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  const f = (t: number) => {
    t = (t + 1) % 1
    return 255 * (t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p)
  }
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)]
}

/** Тот же оттенок и насыщенность с заданной яркостью (светлота HSL подбирается делением пополам). */
function withLuminance(hex: string, target: number): string {
  const [h, s] = toHsl(toRgb(hex))
  let lo = 0
  let hi = 1
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2
    if (luminance(fromHsl([h, s, mid])) < target) lo = mid
    else hi = mid
  }
  return toHex(fromHsl([h, s, (lo + hi) / 2]))
}

/** Светлая заливка (белый текст на ней читается хуже 3:1) → тёмная того же оттенка; иначе null. */
export function darkFill(hex: string): string | null {
  const y = luminance(toRgb(hex))
  return y > 0.3 ? withLuminance(hex, 0.03 + 0.04 * (1 - y)) : null
}

/** Тёмный текст или линия (на тёмном фоне хуже 3:1) → светлые того же оттенка; иначе null. */
export function lightInk(hex: string): string | null {
  const y = luminance(toRgb(hex))
  return y < 0.14 ? withLuminance(hex, 0.6 - y) : null
}

export type ColorResolver = (name: string) => string | null

let palette: CanvasRenderingContext2D | null | undefined

/** Имя цвета CSS (PlantUML и Mermaid понимают те же) → `#rrggbb`; не цвет — null. Нужен DOM (окно). */
export function cssColor(name: string): string | null {
  palette ??= document.createElement('canvas').getContext('2d')
  if (!palette) return null
  palette.fillStyle = '#010203'
  palette.fillStyle = name
  const v = String(palette.fillStyle)
  return v !== '#010203' && /^#[0-9a-f]{6}$/i.test(v) ? v : null
}

const COLOR = /#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|[a-z]+/i

/** `#abc`, `#aabbcc`, `#aabbccdd`, `rgb(r, g, b)`, `rgba(r, g, b, a)` или имя → `#RRGGBB` (и прозрачность); иначе null. */
export function parseColor(value: string, resolve: ColorResolver): { hex: string; alpha?: number } | null {
  const v = value.trim()
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(v)?.[1]
  if (hex) {
    const full = hex.length === 3 ? hex.replace(/./g, (x) => x + x) : hex
    return { hex: `#${full.slice(0, 6)}`.toUpperCase(), ...(full.length === 8 ? { alpha: parseInt(full.slice(6), 16) / 255 } : {}) }
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(v)
  if (rgb) return { hex: toHex([Number(rgb[1]), Number(rgb[2]), Number(rgb[3])]), ...(rgb[4] !== undefined ? { alpha: Number(rgb[4]) } : {}) }
  if (!/^[a-z]+$/i.test(v)) return null
  const named = resolve(v)
  return named ? { hex: named.toUpperCase() } : null
}

/** Цвет обратно в запись: непрозрачный — `#RRGGBB`, с прозрачностью — `rgba()`. */
function formatColor(hex: string, alpha?: number): string {
  if (alpha === undefined || alpha >= 1) return hex
  const [r, g, b] = toRgb(hex)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

// ── Mermaid ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Цвета автора в тексте Mermaid: значения fill / stroke / color / background в `style`, `classDef`, `linkStyle` и
 * цвет `rect …` и `box …` последовательности. Смену темы (`%%{init}%%`, config) в тёмной теме не разбираем — её
 * снимает `secure` при инициализации Mermaid (enhance.ts).
 */
export function mermaidAuthorColors(text: string, resolve: ColorResolver): Set<string> {
  const out = new Set<string>()
  const add = (v: string) => {
    const c = parseColor(v, resolve)
    if (c) out.add(c.hex)
  }
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(style|classDef|linkStyle)\b/i.test(line))
      for (const m of line.matchAll(/\b(?:fill|stroke|color|background(?:-color)?)\s*:\s*(#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|[a-z]+)/gi)) add(m[1]!)
    const lead = /^\s*(?:rect|box)\s+(.*)$/i.exec(line)?.[1]
    const first = lead ? COLOR.exec(lead) : null
    if (first && first.index === 0) add(first[0])
  }
  return out
}

/**
 * Цвета автора в SVG Mermaid под тёмную тему. Mermaid кладёт их как написаны (`#hex`, `rgb()`, имя) в атрибуты
 * fill / stroke и в `style` фигур и подписей. Заливка фигур и фон — `darkFill`; `color`, fill текста, обводка и
 * линии — `lightInk`. Прозрачность и `!important` сохраняются.
 */
export function adaptMermaidSvg(svg: string, explicit: ReadonlySet<string>, resolve: ColorResolver): string {
  if (!explicit.size) return svg
  const swap = (value: string, ink: boolean): string | null => {
    const c = parseColor(value, resolve)
    if (!c || !explicit.has(c.hex)) return null
    const next = ink ? lightInk(c.hex) : darkFill(c.hex)
    return next ? formatColor(next, c.alpha) : null
  }
  return svg.replace(/<([\w:-]+)\b[^>]*>/g, (tag, name: string) => {
    const text = /^(text|tspan)$/i.test(name)
    return tag
      .replace(/\b(fill|stroke)="([^"]+)"/gi, (attr, key: string, value: string) => {
        const next = swap(value, key.toLowerCase() === 'stroke' || text)
        return next ? `${key}="${next}"` : attr
      })
      .replace(/\bstyle="([^"]*)"/i, (attr, css: string) => {
        const out = css.replace(/(^|;)(\s*)(fill|stroke|color|background(?:-color)?)(\s*:\s*)(#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|[a-z]+)/gi, (decl, sep: string, sp: string, key: string, colon: string, value: string) => {
          const k = key.toLowerCase()
          const next = swap(value, k === 'color' || k === 'stroke' || (k === 'fill' && text))
          return next ? `${sep}${sp}${key}${colon}${next}` : decl
        })
        return `style="${out}"`
      })
  })
}

/**
 * Размер SVG Mermaid: у него `width="100%"` и естественная ширина в `max-width` — а `.diagram-view > svg` в CSS
 * подменяет её на 100%, и узкая схема (классы, ER, состояния) раздувалась на всю ленту. Ставим ширину числом.
 */
export function mermaidNaturalSize(svg: string): string {
  return svg.replace(/^<svg\b[^>]*>/, (root) => {
    const w = /\bstyle="[^"]*max-width:\s*([\d.]+)px/i.exec(root)?.[1]
    return w && /\bwidth="100%"/.test(root) ? root.replace(/\bwidth="100%"/, `width="${w}"`) : root
  })
}

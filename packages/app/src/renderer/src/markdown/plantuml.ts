// PlantUML прямо в окне (просьба пользователя 18.11.2026: «у Mermaid и PlantUML — предпросмотр, как это выглядит»).
// Официальный движок, собранный в JavaScript (`@plantuml/core`, MIT), и Graphviz на WebAssembly (`viz-global.js`):
// без Java и без сервера — текст диаграммы никуда не уходит. Грузится лениво, при первой диаграмме (~5 МБ).
// Движку нужен DOM (строит SVG через document), поэтому он работает в окне, а не в воркере; CSP окна для этого
// разрешает только компиляцию WebAssembly ('wasm-unsafe-eval'), eval для JavaScript по-прежнему запрещён.

import { cssColor, darkFill, lightInk } from './diagramColors'

type Engine = typeof import('@plantuml/core/plantuml.js')

let engine: Promise<Engine> | null = null

function load(): Promise<Engine> {
  engine ??= (async () => {
    // UMD Graphviz: в сборке он ставит глобальный Viz или отдаёт модуль — движок ищет PLANTUML_VIZ, затем Viz
    const viz = (await import('@plantuml/core/viz-global.js')) as { default?: unknown }
    const g = globalThis as { Viz?: unknown; PLANTUML_VIZ?: unknown }
    g.PLANTUML_VIZ = g.Viz ?? viz.default ?? viz
    // темы `!theme …` — из своей копии, а не загрузкой файла рядом со страницей
    await import('@plantuml/core/themes.js')
    return import('@plantuml/core/plantuml.js')
  })()
  // не загрузилось — следующая диаграмма попробует снова
  engine.catch(() => {
    engine = null
  })
  return engine
}

/** Строки для движка: без `@start…` (модель прислала только тело) — в `@startuml … @enduml`. */
export function plantumlLines(text: string): string[] {
  const lines = text.replace(/\s+$/, '').split(/\r\n?|\n/)
  return lines.some((l) => /^\s*@start\w+/i.test(l)) ? lines : ['@startuml', ...lines, '@enduml']
}

// тёмный режим движка оставляет полосу активации в последовательности белой (и она закрывает подписи блоков alt) —
// своя заливка, как у прочих фигур тёмного режима; стоит сразу за @startuml, поэтому skinparam автора её перекроет
const DARK_LIFELINE = 'skinparam sequenceLifeLineBackgroundColor #313139'

/**
 * Строки для движка (`plantumlLines` и поправки тёмного режима) и перевод номера строки движка в строку присланного
 * текста: null — строка добавлена нами.
 */
export function plantumlSource(text: string, dark: boolean): { lines: string[]; toSource: (n: number) => number | null } {
  const body = plantumlLines(text)
  const wrapped = body.length > text.replace(/\s+$/, '').split(/\r\n?|\n/).length
  const at = body.findIndex((l) => /^\s*@start\w+/i.test(l))
  const extra = dark && /^\s*@startuml\b/i.test(body[at]) ? [DARK_LIFELINE] : []
  const lines = [...body.slice(0, at + 1), ...extra, ...body.slice(at + 1)]
  const toSource = (n: number): number | null => {
    if (n <= at + 1) return wrapped ? null : n
    if (n <= at + 1 + extra.length) return null
    const m = n - extra.length - (wrapped ? 1 : 0)
    return m >= 1 ? m : null
  }
  return { lines, toSource }
}

// ── цвета автора в тёмной теме (общая часть — diagramColors.ts) ──────────────────────────────────────────────────────

/**
 * Цвета, заданные в тексте схемы (`#RRGGBB`, `#RGB`, `#Имя`, вторая половина градиента `#A/B`, значения `… Color Имя`
 * в skinparam и `<style>`), — `#RRGGBB` заглавными. `resolve` переводит имя цвета в `#rrggbb` (null — не цвет).
 */
export function explicitColors(text: string, resolve: (name: string) => string | null): Set<string> {
  const out = new Set<string>()
  const add = (c: string) => {
    const hex = /^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(c) ? `#${c.slice(0, 6)}` : /^[0-9a-f]{3}$/i.test(c) ? `#${c.replace(/./g, (x) => x + x)}` : resolve(c)
    if (hex && /^#[0-9a-f]{6}$/i.test(hex)) out.add(hex.toUpperCase())
  }
  for (const m of text.matchAll(/#([0-9a-z]+)(?:[/|\\-]#?([0-9a-z]+))?/gi)) {
    add(m[1])
    if (m[2]) add(m[2])
  }
  for (const m of text.matchAll(/colou?r\s*:?\s+([a-z]+)\b/gi)) add(m[1])
  return out
}

/**
 * Поправки SVG движка. Свой фон движка (в тёмном режиме `#1B1B1B` под частью схем — тёмный прямоугольник посреди
 * окна) убираем, если автор фон не задавал: под схемой фон окна в любом стиле. В тёмном режиме цвета автора
 * (`explicit`) приводим к тёмной теме: заливка фигур — `darkFill`, текст, линии и сплошные значки (стрелки:
 * заливка = обводка) — `lightInk`.
 */
export function adaptSvg(svg: string, dark: boolean, explicit: ReadonlySet<string>): string {
  const bg = /^<svg\b[^>]*\bstyle="[^"]*background-color:\s*(#[0-9a-f]{6})/i.exec(svg)?.[1]?.toUpperCase()
  if (bg && !explicit.has(bg)) {
    svg = svg
      .replace(/^(<svg\b[^>]*\bstyle="[^"]*)background-color:\s*#[0-9a-f]{6};?/i, '$1')
      .replace(new RegExp(`<rect x="0" y="0" width="[\\d.]+" height="[\\d.]+" fill="${bg}" stroke="none"\\s*/?>(</rect>)?`, 'i'), '')
  }
  if (!dark || !explicit.size) return svg
  return svg.replace(/<(\w+)\b[^>]*>/g, (tag, name: string) => {
    const fill = /\bfill="(#[0-9a-f]{6})/i.exec(tag)?.[1]?.toUpperCase()
    const stroke = /\bstroke="(#[0-9a-f]{6})/i.exec(tag)?.[1]?.toUpperCase()
    const ink = name === 'text' || (fill !== undefined && fill === stroke)
    return tag
      .replace(/\b(fill|stroke|stop-color)="(#[0-9a-f]{6})([0-9a-f]{2})?"/gi, (attr, key: string, color: string, alpha = '') => {
        const c = color.toUpperCase()
        if (!explicit.has(c)) return attr
        const next = key === 'stroke' || (key === 'fill' && ink) ? lightInk(c) : darkFill(c)
        return next ? `${key}="${next}${alpha}"` : attr
      })
      .replace(/(background-color:\s*)(#[0-9a-f]{6})/i, (all, head: string, color: string) => {
        const next = explicit.has(color.toUpperCase()) ? darkFill(color.toUpperCase()) : null
        return next ? head + next : all
      })
  })
}

/** Ошибка в тексте схемы: строка — в тексте, как его прислали (без добавленного `@startuml`), если движок её назвал. */
export class PlantUmlSyntaxError extends Error {
  constructor(
    message: string,
    readonly line: number | null,
  ) {
    super(message)
  }
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const unescape = (s: string) => s.replace(/&(amp|lt|gt|quot|apos|#(\d+)|#x([0-9a-f]+));/gi, (_, name: string, dec?: string, hex?: string) => (dec ? String.fromCodePoint(Number(dec)) : hex ? String.fromCodePoint(parseInt(hex, 16)) : ENTITIES[name.toLowerCase()]))

/**
 * Ошибку разбора движок не отдаёт в onError, а рисует картинкой (как PlantUML на Java): «PlantUML version …»,
 * «[From textarea (line N) ]», строки текста до ошибочной (она подчёркнута волной) и причина красным. Узнаём её по
 * строке «[From … (line N) ]» — в обычной схеме такой нет. `toSource` — строка движка → строка присланного текста.
 */
export function plantumlError(svg: string, toSource: (n: number) => number | null = (n) => n): PlantUmlSyntaxError | null {
  const texts = [...svg.matchAll(/<text\b([^>]*)>([^<]*)<\/text>/g)].map((m) => ({ attrs: m[1], text: unescape(m[2]).trim() }))
  const from = texts.findIndex((x) => /^\[From .*\(line \d+\)\s*\]$/.test(x.text))
  if (from < 0) return null
  const n = toSource(Number(/\(line (\d+)\)/.exec(texts[from].text)![1])) ?? 0
  const wavy = texts.findIndex((x, i) => i > from && /wavy/.test(x.attrs))
  const reason = texts
    .slice(wavy > 0 ? wavy + 1 : texts.length - 1)
    .map((x) => x.text)
    .filter(Boolean)
    .join(' ')
  return new PlantUmlSyntaxError(reason || 'Syntax Error?', n > 0 ? n : null)
}

/** SVG диаграммы (ещё не очищенный — вставлять только через sanitizeSvg). Ошибка разбора — PlantUmlSyntaxError или Error. */
export async function renderPlantUml(text: string, dark: boolean): Promise<string> {
  const { renderToString } = await load()
  const { lines, toSource } = plantumlSource(text, dark)
  const explicit = explicitColors(text, cssColor)
  return new Promise((ok, bad) =>
    renderToString(
      lines,
      (svg) => {
        const error = plantumlError(svg, toSource)
        if (error) bad(error)
        else ok(adaptSvg(svg, dark, explicit))
      },
      (message) => bad(new Error(message)),
      { dark },
    ),
  )
}

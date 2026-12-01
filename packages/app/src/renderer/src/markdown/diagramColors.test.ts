import { test } from 'node:test'
import assert from 'node:assert/strict'
import { adaptMermaidSvg, mermaidAuthorColors, mermaidNaturalSize, parseColor } from './diagramColors'

const NAMES: Record<string, string> = { lightblue: '#add8e6', white: '#ffffff', black: '#000000' }
const resolve = (name: string) => NAMES[name.toLowerCase()] ?? null
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
// тёмная заливка: белый текст на ней читается (яркость по WCAG меньше 0,1)
const dark = (c: number[]) => {
  const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!) < 0.1
}

test('diagram colors: hex (3, 6, 8 digits), rgb(), rgba(), names; anything else is not a color', () => {
  assert.deepEqual(parseColor('#abc', resolve), { hex: '#AABBCC' })
  assert.deepEqual(parseColor('#e3f2fd', resolve), { hex: '#E3F2FD' })
  assert.deepEqual(parseColor('#ff000080', resolve), { hex: '#FF0000', alpha: 128 / 255 })
  assert.deepEqual(parseColor('rgb(240, 248, 255)', resolve), { hex: '#F0F8FF' })
  assert.deepEqual(parseColor('rgba(255, 235, 238, 0.8)', resolve), { hex: '#FFEBEE', alpha: 0.8 })
  assert.deepEqual(parseColor('LightBlue', resolve), { hex: '#ADD8E6' })
  for (const v of ['none', 'url(#g)', 'Банк', '12px']) assert.equal(parseColor(v, resolve), null, v)
})

test('mermaid: author colors come from style, classDef, linkStyle, rect and box; init and labels do not count', () => {
  const src = [
    "%%{init: {'theme':'base','themeVariables':{'primaryColor':'#123456'}}}%%",
    'sequenceDiagram',
    '  box LightBlue Банк',
    '  box Bank',
    '  rect rgba(255, 235, 238, 0.8)',
    '  A->>B: цвет #654321 в подписи',
    '  style A fill:#e3f2fd,stroke:#1565c0',
    '  classDef note fill:#fff8e1,stroke:#f9a825,color:#333',
    '  linkStyle 0 stroke:black',
  ].join('\n')
  assert.deepEqual([...mermaidAuthorColors(src, resolve)].sort(), ['#000000', '#1565C0', '#333333', '#ADD8E6', '#E3F2FD', '#F9A825', '#FFEBEE', '#FFF8E1'])
})

test('mermaid: in the dark theme author fills turn dark, author text and lines light; Mermaid colors stay', () => {
  const svg =
    '<svg><rect id="node" style="fill:#e3f2fd !important;stroke:#1565c0 !important"></rect>' +
    '<g id="label" style="color:#333 !important"><span style="color:#333 !important">Журнал</span></g>' +
    '<rect id="region" fill="rgba(255, 235, 238, 0.8)" class="rect"></rect><rect id="box" fill="LightBlue" stroke="rgb(0,0,0, 0.5)"></rect>' +
    '<rect id="theme" fill="#eaeaea" style="fill:#1f2020"></rect><text id="t" fill="#333333">x</text></svg>'
  const explicit = new Set(['#E3F2FD', '#1565C0', '#333333', '#FFEBEE', '#ADD8E6'])
  const out = adaptMermaidSvg(svg, explicit, resolve)
  const node = /id="node" style="fill:(#[0-9A-F]{6}) !important;stroke:(#[0-9A-F]{6}) !important"/.exec(out)
  assert.ok(node, out)
  assert.ok(dark(rgb(node[1]!)), `заливка узла тёмная: ${node[1]}`)
  assert.ok(Math.min(...rgb(node[2]!)) > 100, `обводка светлая: ${node[2]}`)
  for (const m of out.matchAll(/color:(#[0-9A-F]{6}) !important/g)) assert.ok(Math.min(...rgb(m[1]!)) > 150, `тёмный текст автора стал светлым: ${m[1]}`)
  const region = /id="region" fill="rgba\((\d+), (\d+), (\d+), 0\.8\)"/.exec(out)
  assert.ok(region && dark([Number(region[1]), Number(region[2]), Number(region[3])]), `подложка rect тёмная, прозрачность та же: ${out}`)
  assert.match(out, /id="box" fill="#[0-9A-F]{6}" stroke="rgb\(0,0,0, 0\.5\)"/, 'box тёмный, обводка Mermaid как была')
  assert.match(out, /id="theme" fill="#eaeaea" style="fill:#1f2020"/, 'цвета Mermaid не тронуты')
  assert.ok(Math.min(...rgb(/id="t" fill="(#[0-9A-F]{6})"/.exec(out)![1]!)) > 150, 'текст автора светлый')
  assert.equal(adaptMermaidSvg(svg, new Set(), resolve), svg, 'без цветов автора — как было')
})

test('mermaid: a narrow diagram keeps its natural width instead of stretching to the feed', () => {
  assert.equal(
    mermaidNaturalSize('<svg id="m" width="100%" xmlns="http://www.w3.org/2000/svg" style="max-width: 184.82421875px;" viewBox="4 4 184.8 308"><g></g></svg>'),
    '<svg id="m" width="184.82421875" xmlns="http://www.w3.org/2000/svg" style="max-width: 184.82421875px;" viewBox="4 4 184.8 308"><g></g></svg>',
  )
  const fixed = '<svg width="300" height="200"><g></g></svg>'
  assert.equal(mermaidNaturalSize(fixed), fixed)
})

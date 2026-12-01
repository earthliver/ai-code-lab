import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PlantUmlSyntaxError, adaptSvg, explicitColors, plantumlError, plantumlLines, plantumlSource } from './plantuml'

test('plantuml: a bare body is wrapped in @startuml … @enduml, trailing blank lines dropped', () => {
  assert.deepEqual(plantumlLines('Alice -> Bob : Hello\r\nBob --> Alice : Hi\n\n'), ['@startuml', 'Alice -> Bob : Hello', 'Bob --> Alice : Hi', '@enduml'])
})

test('plantuml: a diagram with its own @start… stays as it is (any kind, any case, indented)', () => {
  assert.deepEqual(plantumlLines('@startuml\nA -> B\n@enduml'), ['@startuml', 'A -> B', '@enduml'])
  assert.deepEqual(plantumlLines('  @StartMindmap\n* root\n@endmindmap'), ['  @StartMindmap', '* root', '@endmindmap'])
})

// картинка ошибки разбора, как её рисует движок 1.2026.10 (снята в сборке 19.11.2026), и обычная схема
const ERROR_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 413 115"><g>' +
  '<text x="5" y="17" font-style="italic">PlantUML version $version$ / $git.commit.id$ [Unknown compile time]</text>' +
  '<text x="6" y="41.5">[From textarea (line 2) ]</text><text x="5" y="61"> </text><text x="5" y="77">@startuml</text>' +
  '<text x="5" y="92.5" text-decoration="wavy underline">this is not -&gt; -&gt; valid ((</text>' +
  '<text x="5" y="108" fill="#FF0000"> Syntax Error? (Assumed diagram type: sequence)</text></g></svg>'
const GOOD_SVG = '<svg xmlns="http://www.w3.org/2000/svg"><g><text x="5" y="17">CBS</text><text x="60" y="17">pacs.008 (line 2)</text></g></svg>'

test('plantuml: the error picture is an error with its line and reason, a normal diagram is not', () => {
  const e = plantumlError(ERROR_SVG)
  assert.ok(e instanceof PlantUmlSyntaxError)
  assert.equal(e.line, 2)
  assert.equal(e.message, 'Syntax Error? (Assumed diagram type: sequence)')
  assert.equal(plantumlError(GOOD_SVG), null)
})

test('plantuml: the line is counted in the text as sent (without the added @startuml)', () => {
  const { lines, toSource } = plantumlSource('A -> B\nthis is wrong', false)
  assert.deepEqual(lines, ['@startuml', 'A -> B', 'this is wrong', '@enduml'])
  assert.equal(plantumlError(ERROR_SVG.replace('(line 2)', '(line 3)'), toSource)?.line, 2)
  assert.equal(plantumlError(ERROR_SVG.replace('(line 2)', '(line 1)'), toSource)?.line, null)
})

const LIFELINE = 'skinparam sequenceLifeLineBackgroundColor #313139'

test('plantuml: dark mode adds the lifeline fill right after @startuml, line numbers still match the text', () => {
  const own = plantumlSource("' comment\n@startuml\nA -> B\nbad\n@enduml", true)
  assert.deepEqual(own.lines, ["' comment", '@startuml', LIFELINE, 'A -> B', 'bad', '@enduml'])
  assert.deepEqual([1, 2, 3, 4, 5].map(own.toSource), [1, 2, null, 3, 4])
  const bare = plantumlSource('A -> B\nbad', true)
  assert.deepEqual(bare.lines, ['@startuml', LIFELINE, 'A -> B', 'bad', '@enduml'])
  assert.deepEqual([1, 2, 3, 4].map(bare.toSource), [null, null, 1, 2])
  // не @startuml (skinparam для них не тот) и светлый режим — как прислано
  assert.deepEqual(plantumlSource('@startmindmap\n* a\n@endmindmap', true).lines, ['@startmindmap', '* a', '@endmindmap'])
  assert.deepEqual(plantumlSource('@startuml\nA -> B\n@enduml', false).lines, ['@startuml', 'A -> B', '@enduml'])
})

const NAMES: Record<string, string> = { lightblue: '#add8e6', white: '#ffffff', black: '#000000' }
const resolve = (name: string) => NAMES[name.toLowerCase()] ?? null

test('plantuml: colors set in the text: hex, short hex, names, gradients, skinparam values; not colors are skipped', () => {
  const text = ['box "RTGS" #F4F6F7', 'participant A #LightBlue/White', 'skinparam ArrowColor black', 'note over A #abc : x', 'rectangle B #Application', 'A -> B : order #12345678'].join('\n')
  assert.deepEqual([...explicitColors(text, resolve)].sort(), ['#000000', '#123456', '#AABBCC', '#ADD8E6', '#F4F6F7', '#FFFFFF'])
})

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
const fillOf = (svg: string, id: string) => new RegExp(`id="${id}"[^>]*fill="(#[0-9A-F]{6})`).exec(svg)?.[1] ?? ''

test('plantuml: the engine background goes away unless the author set it', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" style="background-color:#1B1B1B;" width="10" height="5"><defs></defs><rect x="0" y="0" width="10" height="5" fill="#1B1B1B" stroke="none"></rect><g></g></svg>'
  assert.equal(adaptSvg(svg, true, new Set()), '<svg xmlns="http://www.w3.org/2000/svg" style="" width="10" height="5"><defs></defs><g></g></svg>')
  const own = svg.replace(/1B1B1B/g, 'FFFFFF')
  assert.equal(adaptSvg(own, false, new Set(['#FFFFFF'])), own)
})

test('plantuml: in dark mode author colors fit the theme, engine colors stay', () => {
  const svg =
    '<svg><rect id="box" fill="#F4F6F7" stroke="#E7E7E7"></rect><rect id="blue" fill="#ADD8E6"></rect><rect id="engine" fill="#313139"></rect>' +
    '<text id="ink" fill="#000000">a</text><text id="white" fill="#FFFFFF">b</text><polygon id="arrow" fill="#000000" stroke="#000000"></polygon>' +
    '<path id="red" fill="#FF0000"></path></svg>'
  const explicit = new Set(['#F4F6F7', '#ADD8E6', '#000000', '#FF0000'])
  const out = adaptSvg(svg, true, explicit)
  // светлые заливки автора — тёмные того же оттенка (у #F4F6F7 и голубого синий канал остаётся старшим)
  for (const id of ['box', 'blue']) {
    const [r, g, b] = rgb(fillOf(out, id))
    assert.ok(Math.max(r, g, b) < 80 && b >= r, `${id}: ${fillOf(out, id)}`)
  }
  // чёрные текст и стрелка автора — светлые; цвета движка, белый текст и насыщенный красный — как были
  assert.ok(Math.min(...rgb(fillOf(out, 'ink'))) > 150, fillOf(out, 'ink'))
  assert.ok(Math.min(...rgb(fillOf(out, 'arrow'))) > 150 && /stroke="#([C-F][0-9A-F]){3}"/.test(out), out)
  assert.equal(fillOf(out, 'engine'), '#313139')
  assert.equal(fillOf(out, 'white'), '#FFFFFF')
  assert.equal(fillOf(out, 'red'), '#FF0000')
  assert.equal(adaptSvg(svg, false, explicit), svg, 'в светлом режиме — как задал автор')
})

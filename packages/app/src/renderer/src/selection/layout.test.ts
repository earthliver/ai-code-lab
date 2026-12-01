import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PROMPTS_EXPORT_FORMAT, PromptSectionSchema, type PromptSection } from '@efpat/shared/prompts'
import { builtinPresets } from './presets'
import {
  defaultSections,
  effectiveSections,
  exportDoc,
  itemFromForm,
  menuFor,
  mergeSections,
  missingBuiltins,
  moveItem,
  moveSection,
  parseImport,
  quickFor,
  renamedSection,
  resolveSections,
  stepItem,
  stepSection,
  withNewBuiltins,
} from './layout'

const ids = (sections: PromptSection[]) => sections.map((s) => `${s.id}[${s.items.map((i) => i.id).join(',')}]`).join(' ')

test('layout: the default menu is the built-in set, every section passes the schema', () => {
  const d = defaultSections()
  assert.deepEqual(
    d.map((s) => s.key),
    ['mine', 'general', 'spec'],
  )
  assert.equal(d.flatMap((s) => s.items).length, builtinPresets().length)
  for (const s of d) assert.ok(PromptSectionSchema.safeParse(s).success, s.id)
  assert.deepEqual(
    menuFor(d, 'a.md').map((p) => p.ref),
    builtinPresets().map((p) => p.id),
    'the same order as before sections existed',
  )
  assert.deepEqual(missingBuiltins(d), [])
})

test('layout: settings of 1.0.4–1.0.5 become sections — own requests in Mine, hidden built-ins gone, rewrites kept', () => {
  const s = effectiveSections({
    items: [{ id: 'p1', title: 'Check FS', text: 'Check it.', edits: false, files: '*.md' }],
    builtin: [
      { id: 'translate', hidden: true },
      { id: 'tests', title: 'Test cases (ours)', text: 'Our template.' },
    ],
    sections: null,
  })
  assert.deepEqual(s[0]!.items, [{ id: 'p1', title: 'Check FS', text: 'Check it.', edits: false, files: '*.md' }])
  assert.ok(!s[1]!.items.some((i) => i.ref === 'translate'))
  const r = resolveSections(s)
  const tests = r[2]!.items.find((i) => i.item.ref === 'tests')!
  assert.equal(tests.preset.label, 'Test cases (ours)')
  assert.equal(tests.preset.text, 'Our template.')
  assert.ok(tests.changed)
  assert.deepEqual(
    missingBuiltins(s).map((p) => p.id),
    ['translate'],
  )
  // сохранённые разделы важнее прежних полей
  const own: PromptSection[] = [{ id: 'x', title: 'Only', items: [{ id: 'explain', ref: 'explain' }] }]
  assert.equal(effectiveSections({ items: [], builtin: [{ id: 'explain', hidden: true }], sections: own }), own)
})

test('layout: menu items carry the section title, masks filter, unknown built-ins are skipped', () => {
  const s: PromptSection[] = [
    { id: 'a', title: 'Analysts', items: [{ id: 'p1', title: 'Mine', text: 'x', files: 'specs/**' }, { id: 'future', ref: 'zzz' }] },
    { id: 'spec', key: 'spec', items: [{ id: 'review', ref: 'review', title: 'Review FS' }] },
  ]
  const m = menuFor(s, 'specs/order.md')
  assert.deepEqual(
    m.map((p) => [p.label, p.group]),
    [
      ['Mine', 'Analysts'],
      ['Review FS', 'Для спецификаций'],
    ],
  )
  assert.deepEqual(
    menuFor(s, 'notes.md').map((p) => p.label),
    ['Review FS'],
  )
  assert.equal(m[1]!.ref, 'review')
  assert.equal(new Set(m.map((p) => p.id)).size, m.length, 'menu ids are unique')
})

test('layout: the quick menu is the General section — whatever is moved there, renamed or not; no section, no items', () => {
  const d = defaultSections()
  assert.deepEqual(
    quickFor(d, 'a.md').map((p) => p.ref),
    ['explain', 'improve', 'shorten', 'translate'],
  )
  // своё и встроенный из другого раздела, перенесённые в «Общие», — в быстром меню; маска действует
  let s = moveItem(d, 'spec', 'tests', 'general', 'explain')
  s = s.map((x) => (x.key === 'general' ? { ...renamedSection(x, 'Частые'), items: [...x.items, { id: 'p1', title: 'Glossary', text: 'Terms.', files: '*.md' }] } : x))
  assert.deepEqual(
    quickFor(s, 'specs/a.md').map((p) => p.label.slice(0, 9)),
    ['Тест-кейс', 'Объяснить', 'Улучшить ', 'Сократить', 'Перевести', 'Glossary'],
  )
  assert.ok(!quickFor(s, 'a.ts').some((p) => p.label === 'Glossary'), 'mask *.md')
  assert.deepEqual(quickFor(s.filter((x) => x.key !== 'general'), 'a.md'), [])
})

test('layout: a built-in section keeps no title while it has its default one', () => {
  const spec = defaultSections()[2]!
  assert.equal(renamedSection(spec, 'Для спецификаций').title, undefined)
  assert.equal(renamedSection(spec, '  ').title, undefined)
  assert.equal(renamedSection(spec, 'ФС').title, 'ФС')
  assert.equal(renamedSection({ ...spec, title: 'ФС' }, 'Для спецификаций').title, undefined)
  assert.equal(renamedSection({ id: 'x', title: 'QA', items: [] }, ' ').title, 'QA', 'an own section never loses its title')
})

test('layout: a form keeps only the differences of a built-in; the same text is not a change', () => {
  const review = builtinPresets().find((p) => p.id === 'review')!
  assert.deepEqual(itemFromForm('review', { title: review.label, text: review.text, files: ' ', edits: review.edits }, review), { id: 'review', ref: 'review' })
  assert.deepEqual(itemFromForm('review', { title: 'Mine', text: review.text, files: '*.md', edits: true }, review), {
    id: 'review',
    ref: 'review',
    title: 'Mine',
    edits: true,
    files: '*.md',
  })
  assert.deepEqual(itemFromForm('p1', { title: ' T ', text: ' X ', files: '', edits: false }), { id: 'p1', title: 'T', text: 'X', edits: false })
})

test('layout: items move inside a section, across sections and at the edges; sections reorder', () => {
  const d = defaultSections()
  const g = d[1]!.items.map((i) => i.id)
  let s = stepItem(d, 'general', g[0]!, 1)
  assert.deepEqual(
    s[1]!.items.slice(0, 2).map((i) => i.id),
    [g[1], g[0]],
  )
  // первый пункт «Общих» вверх — в конец «Моих»
  s = stepItem(d, 'general', g[0]!, -1)
  assert.deepEqual(
    s[0]!.items.map((i) => i.id),
    [g[0]],
  )
  // последний «Общих» вниз — в начало «Для спецификаций»
  s = stepItem(d, 'general', g.at(-1)!, 1)
  assert.equal(s[2]!.items[0]!.id, g.at(-1))
  // перетаскивание: перед пунктом другого раздела; исходный список не тронут
  s = moveItem(d, 'spec', 'tests', 'general', g[1])
  assert.deepEqual(
    s[1]!.items.map((i) => i.id),
    [g[0], 'tests', ...g.slice(1)],
  )
  assert.ok(d[2]!.items.some((i) => i.id === 'tests'))
  // занятый id в чужом разделе получает другой
  const clash: PromptSection[] = [
    { id: 'a', title: 'A', items: [{ id: 'p', title: 'one', text: '1' }] },
    { id: 'b', title: 'B', items: [{ id: 'p', title: 'two', text: '2' }] },
  ]
  assert.equal(ids(moveItem(clash, 'a', 'p', 'b')), 'a[] b[p,p-2]')
  assert.equal(ids(stepSection(clash, 'b', -1)), 'b[p] a[p]')
  assert.equal(ids(moveSection(clash, 'a')), 'b[p] a[p]')
  assert.equal(ids(moveSection(clash, 'b', 'a')), 'b[p] a[p]')
})

test('layout: import takes our export or a team file; merge adds what is missing, replace is the file itself', () => {
  const mine: PromptSection[] = [
    { id: 'a', title: 'Analysts', items: [{ id: 'p1', title: 'Checklist', text: 'Check.' }] },
    { id: 'spec', key: 'spec', items: [{ id: 'review', ref: 'review' }] },
  ]
  const doc = JSON.parse(JSON.stringify(exportDoc(mine)))
  assert.equal(doc.format, PROMPTS_EXPORT_FORMAT)
  const back = parseImport(doc, 'x')
  assert.ok('sections' in back)
  assert.deepEqual(back.sections, mine)

  const team = parseImport({ version: 1, prompts: [{ title: 'Jira comment', text: 'Phrase it.' }, { title: 'Second', text: 'y', files: '*.md' }] }, 'prompts')
  assert.ok('sections' in team)
  assert.equal(team.sections[0]!.title, 'prompts')
  assert.deepEqual(
    team.sections[0]!.items.map((i) => i.title),
    ['Jira comment', 'Second'],
  )
  assert.ok('error' in parseImport({ format: PROMPTS_EXPORT_FORMAT, version: 2, sections: [] }, 'x'))
  assert.ok('error' in parseImport('nope', 'x'))

  // слияние: «Analysts» пополняется новым, повтор «Checklist» и встроенный review пропускаются, новый раздел — в конец
  const incoming: PromptSection[] = [
    {
      id: 'z',
      title: 'analysts',
      items: [
        { id: 'p1', title: 'checklist', text: 'Other text.' },
        { id: 'p2', title: 'Glossary', text: 'Terms.' },
      ],
    },
    { id: 'spec', key: 'spec', items: [{ id: 'review', ref: 'review', title: 'Renamed' }, { id: 'tests', ref: 'tests' }] },
    { id: 'a', title: 'QA', items: [{ id: 'q', title: 'Bugs', text: 'Find bugs.' }] },
  ]
  const m = mergeSections(mine, incoming)
  assert.equal(m.added, 3)
  assert.equal(m.skipped, 2)
  assert.equal(ids(m.sections), 'a[p1,p2] spec[review,tests] a-2[q]')
  assert.equal(m.sections[1]!.items[0]!.title, undefined, 'what is already there does not change')
  assert.equal(ids(mine), 'a[p1] spec[review]', 'the current list is not mutated')
})

test('layout: a built-in added later joins a menu saved before it — right after its predecessor, once', () => {
  const before = defaultSections().map((sec) => ({ ...sec, items: sec.items.filter((i) => i.ref !== 'plantuml') }))
  // menu of 1.0.7: no `known`, PlantUML did not exist — it goes right after Mermaid
  const joined = effectiveSections({ items: [], builtin: [], sections: before })
  const spec = joined.find((x) => x.key === 'spec')!.items.map((i) => i.ref)
  assert.equal(spec[spec.indexOf('mermaid') + 1], 'plantuml')
  assert.deepEqual(missingBuiltins(joined), [])
  assert.equal(withNewBuiltins(before, undefined), joined, 'the same result for the same menu')
  // Mermaid moved to General — PlantUML follows it there
  const moved = moveItem(before, 'spec', 'mermaid', 'general')
  const g = withNewBuiltins(moved, undefined).find((x) => x.key === 'general')!.items.map((i) => i.ref)
  assert.deepEqual(g.slice(-2), ['mermaid', 'plantuml'])
  // Mermaid removed — PlantUML goes to the end of its own section
  const noMermaid = before.map((sec) => ({ ...sec, items: sec.items.filter((i) => i.ref !== 'mermaid') }))
  assert.equal(withNewBuiltins(noMermaid, undefined).find((x) => x.key === 'spec')!.items.at(-1)!.ref, 'plantuml')
  // saved after PlantUML appeared and it was removed on purpose — it stays out
  const all = builtinPresets().map((b) => b.id)
  assert.equal(withNewBuiltins(before, all), before)
  assert.deepEqual(missingBuiltins(effectiveSections({ items: [], builtin: [], sections: before, known: all })).map((b) => b.id), ['plantuml'])
  // already in the menu — no duplicate
  assert.equal(withNewBuiltins(defaultSections(), undefined).flatMap((x) => x.items).filter((i) => i.ref === 'plantuml').length, 1)
})

// Меню «Спросить ИИ о выделенном» по разделам (просьба пользователя 12.11.2026: разделы удалять и добавлять, пункты
// переставлять, вернуть исходное, импорт и экспорт). Хранится `prompts.sections`; пока меню не правили (null) —
// исходный набор плюс прежние свои запросы и правки встроенных из 1.0.4–1.0.5. Здесь только чистые функции.
import { t } from '@efpat/shared/i18n'
import {
  matchesFiles,
  PROMPT_SECTIONS_MAX,
  PROMPTS_EXPORT_FORMAT,
  PROMPTS_MAX,
  ProjectPromptsSchema,
  PromptsExportSchema,
  type BuiltinPromptPatch,
  type PromptItem,
  type PromptPreset,
  type PromptSection,
} from '@efpat/shared/prompts'
import { builtinPresets, type SelectionPreset } from './presets'

export type SectionKey = NonNullable<PromptSection['key']>

const KEY_TITLE: Record<SectionKey, () => string> = {
  mine: () => t('Мои'),
  general: () => t('Общие'),
  spec: () => t('Для спецификаций'),
}

/** Настройки меню в том виде, в каком их хранит `settings.prompts`. */
export interface PromptsSettings {
  items: PromptPreset[]
  builtin: BuiltinPromptPatch[]
  sections: PromptSection[] | null
  /** встроенные запросы, которые были, когда меню сохраняли (нет — сохранено в 1.0.5–1.0.7) */
  known?: string[]
}

/** Встроенные запросы 1.0.4–1.0.7: меню, сохранённое тогда, знало только их. */
const KNOWN_BEFORE = ['explain', 'improve', 'shorten', 'translate', 'review', 'questions', 'acceptance', 'tests', 'story', 'mermaid', 'fields', 'consistency']

/** Все встроенные запросы этой версии — записываются вместе с меню (`known`). */
export const builtinIds = (): string[] => builtinPresets().map((b) => b.id)

const withNewCache = new WeakMap<readonly PromptSection[], { known: string; result: PromptSection[] }>()

/**
 * Встроенные запросы, появившиеся после сохранения меню (PlantUML — с 1.0.8), встают в него сами: сразу за предыдущим
 * встроенным по исходному порядку (PlantUML — за Mermaid), а его нет в меню — в конец исходного раздела. Убранные
 * пользователем позже не возвращаются: их id уже в `known`. Результат для одного и того же меню — тот же массив.
 */
export function withNewBuiltins(sections: readonly PromptSection[], known: readonly string[] | undefined): PromptSection[] {
  const key = known ? known.join(',') : '-'
  const cached = withNewCache.get(sections)
  if (cached?.known === key) return cached.result
  const all = builtinPresets()
  const seen = new Set(known ?? KNOWN_BEFORE)
  const out = sections.map((s) => ({ ...s, items: [...s.items] }))
  const used = new Set(out.flatMap((s) => s.items.map((i) => i.ref).filter(Boolean)))
  let changed = false
  all.forEach((b, n) => {
    if (seen.has(b.id) || used.has(b.id)) return
    const prev = all[n - 1]?.id
    const item = (s: PromptSection): PromptItem => ({ id: freeId(b.id, new Set(s.items.map((i) => i.id))), ref: b.id })
    const after = prev ? out.find((s) => s.items.some((i) => i.ref === prev)) : undefined
    const target = after ?? out.find((s) => s.key === b.group)
    if (!target || target.items.length >= PROMPTS_MAX) return
    const at = after ? after.items.findIndex((i) => i.ref === prev) + 1 : target.items.length
    target.items.splice(at, 0, item(target))
    used.add(b.id)
    changed = true
  })
  const result = changed ? out : (sections as PromptSection[])
  withNewCache.set(sections, { known: key, result })
  return result
}

/** Название раздела: своё или исходное по языку окна. */
export function sectionTitle(s: PromptSection): string {
  return s.title ?? (s.key ? KEY_TITLE[s.key]() : '')
}

/** Раздел с новым названием; у исходного раздела его название (или пустое) не хранится — следует языку окна. */
export function renamedSection(s: PromptSection, title: string): PromptSection {
  const next = title.trim().slice(0, 80)
  const { title: _old, ...rest } = s
  if (s.key && (!next || next === KEY_TITLE[s.key]())) return rest
  return { ...rest, title: next || sectionTitle(s) }
}

/** Исходное меню: «Мои» (пусто), «Общие» и «Для спецификаций» со встроенными запросами. */
export function defaultSections(): PromptSection[] {
  const b = builtinPresets()
  const refs = (group: string): PromptItem[] => b.filter((p) => p.group === group).map((p) => ({ id: p.id, ref: p.id }))
  return [
    { id: 'mine', key: 'mine', items: [] },
    { id: 'general', key: 'general', items: refs('general') },
    { id: 'spec', key: 'spec', items: refs('spec') },
  ]
}

/** Разделы меню; до первой правки в редакторе — исходное меню со своими запросами и правками встроенных 1.0.4–1.0.5. */
export function effectiveSections(p: PromptsSettings | undefined | null): PromptSection[] {
  if (p?.sections) return withNewBuiltins(p.sections, p.known)
  const out = defaultSections()
  if (!p) return out
  const patches = new Map(p.builtin.map((x) => [x.id, x]))
  for (const s of out) {
    s.items = s.items.flatMap((i): PromptItem[] => {
      const x = patches.get(i.ref!)
      if (x?.hidden) return []
      return [
        {
          ...i,
          ...(x?.title ? { title: x.title } : {}),
          ...(x?.text ? { text: x.text } : {}),
          ...(x?.edits !== undefined ? { edits: x.edits } : {}),
          ...(x?.files ? { files: x.files } : {}),
        },
      ]
    })
  }
  out[0]!.items = p.items.map((x) => ({ id: x.id, title: x.title, text: x.text, edits: x.edits, ...(x.files ? { files: x.files } : {}) }))
  return out
}

export interface ResolvedItem {
  item: PromptItem
  /** как пункт идёт в меню */
  preset: SelectionPreset
  /** встроенный запрос, на котором основан пункт */
  base?: SelectionPreset
  /** у встроенного переписаны название, текст, маска или правка файла */
  changed: boolean
}

export interface ResolvedSection {
  section: PromptSection
  title: string
  items: ResolvedItem[]
}

/** Разделы с готовыми пунктами меню; встроенный из более новой версии (неизвестный `ref`) пропускается. */
export function resolveSections(sections: readonly PromptSection[]): ResolvedSection[] {
  const base = new Map(builtinPresets().map((p) => [p.id, p]))
  return sections.map((section) => {
    const title = sectionTitle(section)
    const items = section.items.flatMap((item): ResolvedItem[] => {
      const b = item.ref ? base.get(item.ref) : undefined
      if (item.ref && !b) return []
      const id = `${section.id}:${item.id}`
      if (b) {
        const preset: SelectionPreset = { ...b, id, ref: b.id, label: item.title ?? b.label, text: item.text ?? b.text, edits: item.edits ?? b.edits, group: title }
        const changed = item.title !== undefined || item.text !== undefined || item.edits !== undefined || !!item.files
        return [{ item, preset, base: b, changed }]
      }
      return [{ item, preset: { id, label: item.title!, text: item.text!, edits: item.edits ?? false, icon: 'account', group: title }, changed: false }]
    })
    return { section, title, items }
  })
}

/** Пункты меню для файла (`rel` — путь от корня папки проекта) по порядку разделов, с маской файлов. */
export function menuFor(sections: readonly PromptSection[], rel: string): SelectionPreset[] {
  return resolveSections(sections).flatMap((s) => s.items.filter((i) => matchesFiles(i.item.files, rel)).map((i) => i.preset))
}

/** Раздел быстрого меню — «Общие» (исходный `general`, как бы его ни переименовали). */
export const QUICK_SECTION: SectionKey = 'general'

/**
 * Быстрое меню над выделением (правая кнопка в редакторе и просмотре): пункты раздела «Общие» по порядку и маскам.
 * Раздел удалили — быстрых пунктов нет, остаётся «Спросить ИИ о выделенном…».
 */
export function quickFor(sections: readonly PromptSection[], rel: string): SelectionPreset[] {
  const s = sections.find((x) => x.key === QUICK_SECTION)
  return s ? menuFor([s], rel) : []
}

/** Встроенные запросы, которых в меню нет (их убрали или удалили раздел). */
export function missingBuiltins(sections: readonly PromptSection[]): SelectionPreset[] {
  const used = new Set(sections.flatMap((s) => s.items.map((i) => i.ref).filter(Boolean)))
  return builtinPresets().filter((b) => !used.has(b.id))
}

/** Свободный id из `taken` на основе `base`. */
export function freeId(base: string, taken: ReadonlySet<string>): string {
  const clean = base.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 30) || 'p'
  if (!taken.has(clean)) return clean
  for (let n = 2; ; n++) if (!taken.has(`${clean}-${n}`)) return `${clean}-${n}`
}

/** Новый id для пункта или раздела: по времени, без совпадений с `taken`. */
export function newId(prefix: 'p' | 's', taken: ReadonlySet<string>): string {
  return freeId(`${prefix}${Date.now().toString(36)}`, taken)
}

export interface ItemForm {
  title: string
  text: string
  files: string
  edits: boolean
}

/**
 * Пункт из формы редактора. У встроенного хранятся только отличия от него (тот же текст — не правка), у своего —
 * название и текст целиком.
 */
export function itemFromForm(id: string, form: ItemForm, base?: SelectionPreset): PromptItem {
  const title = form.title.trim().slice(0, 80)
  const text = form.text.trim().slice(0, 4000)
  const files = form.files.trim().slice(0, 200)
  if (base)
    return {
      id,
      ref: base.id,
      ...(title && title !== base.label ? { title } : {}),
      ...(text && text !== base.text ? { text } : {}),
      ...(form.edits !== base.edits ? { edits: form.edits } : {}),
      ...(files ? { files } : {}),
    }
  return { id, title, text, edits: form.edits, ...(files ? { files } : {}) }
}

// --- перестановки: всё возвращает новый список, исходный не меняется ---

const clone = (sections: readonly PromptSection[]): PromptSection[] => sections.map((s) => ({ ...s, items: [...s.items] }))

/** Перенести пункт в раздел `toSid` перед пунктом `beforeId` (нет — в конец раздела). */
export function moveItem(sections: readonly PromptSection[], fromSid: string, itemId: string, toSid: string, beforeId?: string): PromptSection[] {
  const out = clone(sections)
  const from = out.find((s) => s.id === fromSid)
  const to = out.find((s) => s.id === toSid)
  const at = from?.items.findIndex((i) => i.id === itemId) ?? -1
  if (!from || !to || at < 0 || beforeId === itemId) return out
  if (to !== from && to.items.length >= PROMPTS_MAX) return out
  const [item] = from.items.splice(at, 1)
  // в чужом разделе такой id может быть занят
  const moved = to === from ? item! : { ...item!, id: freeId(item!.id, new Set(to.items.map((i) => i.id))) }
  const idx = beforeId ? to.items.findIndex((i) => i.id === beforeId) : -1
  to.items.splice(idx < 0 ? to.items.length : idx, 0, moved)
  return out
}

/** Пункт на шаг вверх или вниз; с края раздела — в конец предыдущего или в начало следующего. */
export function stepItem(sections: readonly PromptSection[], sid: string, itemId: string, dir: -1 | 1): PromptSection[] {
  const si = sections.findIndex((s) => s.id === sid)
  const items = sections[si]?.items ?? []
  const at = items.findIndex((i) => i.id === itemId)
  if (at < 0) return clone(sections)
  const next = at + dir
  if (next >= 0 && next < items.length) {
    const out = clone(sections)
    const list = out[si]!.items
    ;[list[at], list[next]] = [list[next]!, list[at]!]
    return out
  }
  const target = sections[si + dir]
  if (!target) return clone(sections)
  return moveItem(sections, sid, itemId, target.id, dir < 0 ? undefined : target.items[0]?.id)
}

/** Раздел перед разделом `beforeSid` (нет — в конец). */
export function moveSection(sections: readonly PromptSection[], sid: string, beforeSid?: string): PromptSection[] {
  const out = clone(sections)
  const at = out.findIndex((s) => s.id === sid)
  if (at < 0 || sid === beforeSid) return out
  const [s] = out.splice(at, 1)
  const idx = beforeSid ? out.findIndex((x) => x.id === beforeSid) : -1
  out.splice(idx < 0 ? out.length : idx, 0, s!)
  return out
}

export function stepSection(sections: readonly PromptSection[], sid: string, dir: -1 | 1): PromptSection[] {
  const out = clone(sections)
  const at = out.findIndex((s) => s.id === sid)
  const next = at + dir
  if (at < 0 || next < 0 || next >= out.length) return out
  ;[out[at], out[next]] = [out[next]!, out[at]!]
  return out
}

// --- импорт и экспорт ---

/** Содержимое файла экспорта. */
export function exportDoc(sections: readonly PromptSection[]): { format: string; version: 1; sections: PromptSection[] } {
  return { format: PROMPTS_EXPORT_FORMAT, version: 1, sections: clone(sections) }
}

/**
 * Разделы из файла импорта: свой экспорт или файл запросов команды `.efpat/prompts.json` (он становится одним разделом
 * `title`). Не подошло ни то ни другое — текст ошибки.
 */
export function parseImport(raw: unknown, title: string): { sections: PromptSection[] } | { error: string } {
  const own = PromptsExportSchema.safeParse(raw)
  if (own.success) return { sections: own.data.sections }
  const team = ProjectPromptsSchema.safeParse(raw)
  if (team.success) {
    const taken = new Set<string>()
    const items = team.data.prompts.map((p, i): PromptItem => {
      const id = freeId(p.id ?? `p${i + 1}`, taken)
      taken.add(id)
      return { id, title: p.title, text: p.text, edits: p.edits, ...(p.files ? { files: p.files } : {}) }
    })
    return { sections: [{ id: 'import', title: title.trim().slice(0, 80) || t('Импорт'), items }] }
  }
  const issue = own.error.issues[0]
  return { error: issue ? `${issue.path.join('.') || '—'}: ${issue.message}` : t('неизвестный формат') }
}

const norm = (s: string) => s.trim().toLowerCase()

/**
 * Дополнить меню разделами из файла. Раздел с тем же названием (или тем же исходным разделом) пополняется, новый —
 * добавляется в конец. Повтор — встроенный, который уже есть где-либо в меню, или свой с тем же названием в этом
 * разделе — пропускается: что уже есть, не меняется. Сверх пределов — тоже пропуск.
 */
export function mergeSections(current: readonly PromptSection[], incoming: readonly PromptSection[]): { sections: PromptSection[]; added: number; skipped: number } {
  const out = clone(current)
  const refs = new Set(out.flatMap((s) => s.items.map((i) => i.ref).filter(Boolean)))
  let added = 0
  let skipped = 0
  for (const inc of incoming) {
    let target = out.find((s) => (inc.key && s.key === inc.key && !s.title && !inc.title) || norm(sectionTitle(s)) === norm(sectionTitle(inc)))
    if (!target) {
      if (out.length >= PROMPT_SECTIONS_MAX) {
        skipped += inc.items.length
        continue
      }
      target = { ...inc, id: freeId(inc.id, new Set(out.map((s) => s.id))), items: [] }
      out.push(target)
    }
    for (const item of inc.items) {
      const dup = item.ref ? refs.has(item.ref) : target.items.some((i) => !i.ref && norm(i.title ?? '') === norm(item.title ?? ''))
      if (dup || target.items.length >= PROMPTS_MAX) {
        skipped++
        continue
      }
      target.items.push({ ...item, id: freeId(item.id, new Set(target.items.map((i) => i.id))) })
      if (item.ref) refs.add(item.ref)
      added++
    }
  }
  return { sections: out, added, skipped }
}

/** Сколько всего пунктов в разделах. */
export const itemCount = (sections: readonly PromptSection[]) => sections.reduce((n, s) => n + s.items.length, 0)

// Редактор запросов к выделенному (просьбы пользователя 12.11.2026): всё меню Ctrl+I в одной вкладке. Разделы —
// добавить, переименовать, переставить, удалить; пункты — свои и встроенные, перестановка стрелками и перетаскиванием,
// в том числе между разделами; «Восстановить по умолчанию»; экспорт и импорт файлом (дополнить или заменить). Запросы
// команды папки проекта — только просмотр: они правятся в .efpat/prompts.json, который расходится через Git.
import { useCallback, useEffect, useState } from 'react'
import { t, tp } from '@efpat/shared/i18n'
import { PROMPT_SECTIONS_MAX, PROMPTS_IMPORT_MAX_BYTES, PROMPTS_MAX, type PromptItem, type PromptSection, type ProjectPrompts } from '@efpat/shared/prompts'
import { openEditor, type EditorProps } from '../editors/registry'
import { basename } from '../files/paths'
import { invoke } from '../ipc'
import { useApp } from '../state/app'
import { notify } from '../state/notify'
import { confirm } from '../workbench/Dialogs'
import { builtinPresets } from './presets'
import {
  effectiveSections,
  exportDoc,
  freeId,
  itemCount,
  itemFromForm,
  mergeSections,
  missingBuiltins,
  moveItem,
  moveSection,
  newId,
  parseImport,
  renamedSection,
  resolveSections,
  stepItem,
  stepSection,
  QUICK_SECTION,
  type ItemForm,
  type ResolvedItem,
} from './layout'
import { openProjectPromptsFile, projectPrompts, projectPromptsPath, saveSections } from './custom'
import { formatKey } from '../commands/keybindings'

// Что выбрано: `s:<раздел>`, `i:<раздел>:<пункт>`, `n:<раздел>` (новый пункт), `ns` (новый раздел),
// `m:<встроенный>` (не в меню), `t:<папка>:<запрос>` (команда). Id без двоеточий (схема).
type Selected =
  | { kind: 'section'; section: PromptSection; index: number }
  | { kind: 'item'; section: PromptSection; r: ResolvedItem }
  | { kind: 'new-item'; section: PromptSection }
  | { kind: 'new-section' }
  | { kind: 'missing'; ref: string }
  | { kind: 'team'; root: string; title: string; text: string; files: string; edits: boolean }

type Drag = { kind: 'item'; sid: string; iid: string } | { kind: 'section'; sid: string }

const EMPTY: ItemForm = { title: '', text: '', files: '', edits: false }
const NO_FOLDERS: string[] = []
// маска с путём собирается из частей: косая черта со звёздочкой в строке для сканера переводов (i18n/scan.ts) — начало
// комментария, и всё ниже выпало бы из проверки
const PATH_MASK = ['specs', '**'].join('/')

/** подсказка у раздела быстрого меню */
const QUICK_HINT = () => t('Быстрое меню: запросы этого раздела видны и в меню правой кнопки над выделением')

const sameForm = (a: ItemForm, b: ItemForm) => a.title === b.title && a.text === b.text && a.files === b.files && a.edits === b.edits

/** Где теперь пункт после перестановки: тот же объект, иначе тот же встроенный или своё название и текст. */
function locate(sections: PromptSection[], orig: PromptItem): string | null {
  for (const s of sections) for (const i of s.items) if (i === orig) return `i:${s.id}:${i.id}`
  for (const s of sections)
    for (const i of s.items) if ((orig.ref && i.ref === orig.ref) || (!orig.ref && i.title === orig.title && i.text === orig.text)) return `i:${s.id}:${i.id}`
  return null
}

/** Первый пункт меню (или раздел) — что выбрать после импорта и восстановления. */
function firstKey(sections: PromptSection[]): string {
  const s = sections.find((x) => x.items.length) ?? sections[0]
  if (!s) return 'ns'
  return s.items[0] ? `i:${s.id}:${s.items[0].id}` : `s:${s.id}`
}

export function PromptsEditor(_props: EditorProps<object>) {
  const prompts = useApp((st) => st.settings?.prompts)
  const folders = useApp((st) => st.workspace?.folders) ?? NO_FOLDERS
  const sections = effectiveSections(prompts)
  const resolved = resolveSections(sections)
  const missing = missingBuiltins(sections)
  const [key, setKey] = useState<string>(() => firstKey(sections))
  const [draft, setDraft] = useState<ItemForm | null>(null)
  const [team, setTeam] = useState<{ root: string; r: ProjectPrompts | null }[]>([])
  const [drag, setDrag] = useState<Drag | null>(null)
  const [over, setOver] = useState<string | null>(null)

  const loadTeam = useCallback(() => {
    setTeam(folders.map((root) => ({ root, r: null })))
    void Promise.all(folders.map((root) => projectPrompts(root).then((r) => ({ root, r })))).then(setTeam)
  }, [folders])
  useEffect(loadTeam, [loadTeam])

  const selected = ((): Selected | null => {
    const [kind, a, b] = key.split(':')
    if (kind === 'ns') return sections.length < PROMPT_SECTIONS_MAX ? { kind: 'new-section' } : null
    if (kind === 'm') return missing.some((p) => p.id === a) ? { kind: 'missing', ref: a! } : null
    if (kind === 't') {
      const g = team[Number(a)]
      const p = g?.r?.status === 'ok' ? g.r.prompts[Number(b)] : undefined
      return p && g ? { kind: 'team', root: g.root, title: p.title, text: p.text, files: p.files ?? '', edits: p.edits } : null
    }
    const index = sections.findIndex((s) => s.id === a)
    const section = sections[index]
    if (!section) return null
    if (kind === 's') return { kind: 'section', section, index }
    if (kind === 'n') return { kind: 'new-item', section }
    const r = resolved[index]!.items.find((x) => x.item.id === b)
    return kind === 'i' && r ? { kind: 'item', section, r } : null
  })()

  const source = ((): ItemForm => {
    if (!selected) return EMPTY
    switch (selected.kind) {
      case 'section':
        return { ...EMPTY, title: resolved[selected.index]!.title }
      case 'item':
        return { title: selected.r.preset.label, text: selected.r.preset.text, files: selected.r.item.files ?? '', edits: selected.r.preset.edits }
      case 'missing': {
        const p = missing.find((x) => x.id === selected.ref)!
        return { title: p.label, text: p.text, files: '', edits: p.edits }
      }
      case 'team':
        return { title: selected.title, text: selected.text, files: selected.files, edits: selected.edits }
      default:
        return EMPTY
    }
  })()
  const value = draft ?? source
  const dirty = !!draft && !sameForm(draft, source)
  const isSection = selected?.kind === 'section' || selected?.kind === 'new-section'
  const readOnly = selected?.kind === 'missing' || selected?.kind === 'team'
  const valid = isSection ? !!value.title.trim() || selected?.kind === 'section' : !!value.title.trim() && !!value.text.trim()
  const set = (p: Partial<ItemForm>) => setDraft({ ...value, ...p })

  const commit = (next: PromptSection[] | null) => saveSections(next)

  /** Сохранить форму; false — нечего или нельзя. */
  const save = async (): Promise<boolean> => {
    if (!selected || readOnly || !valid) return false
    switch (selected.kind) {
      case 'section':
        await commit(sections.map((s) => (s.id === selected.section.id ? renamedSection(s, value.title) : s)))
        break
      case 'new-section': {
        const id = newId('s', new Set(sections.map((s) => s.id)))
        await commit([...sections, { id, title: value.title.trim().slice(0, 80), items: [] }])
        setDraft(null)
        setKey(`s:${id}`)
        return true
      }
      case 'item':
        await commit(
          sections.map((s) =>
            s.id === selected.section.id ? { ...s, items: s.items.map((i) => (i.id === selected.r.item.id ? itemFromForm(i.id, value, selected.r.base) : i)) } : s,
          ),
        )
        break
      case 'new-item': {
        if (selected.section.items.length >= PROMPTS_MAX) {
          notify('warning', t('В разделе не больше {n} запросов', { n: PROMPTS_MAX }))
          return false
        }
        const id = newId('p', new Set(selected.section.items.map((i) => i.id)))
        await commit(sections.map((s) => (s.id === selected.section.id ? { ...s, items: [...s.items, itemFromForm(id, value)] } : s)))
        setDraft(null)
        setKey(`i:${selected.section.id}:${id}`)
        return true
      }
    }
    setDraft(null)
    return true
  }

  /** Перейти к другому пункту; несохранённая форма — спросить. */
  const select = async (k: string) => {
    if (k === key) return
    if (dirty) {
      const r = await confirm(
        t('Запросы к выделенному'),
        t('Сохранить изменения в «{title}»?', { title: value.title.trim() || t('Новый запрос') }),
        [...(valid ? [{ id: 'save', label: t('Сохранить'), primary: true }] : []), { id: 'drop', label: t('Не сохранять') }, { id: 'cancel', label: t('Отмена') }],
      )
      if (r === 'cancel') return
      if (r === 'save' && !(await save())) return
    }
    setDraft(null)
    setKey(k)
  }
  const pick = (k: string) => void select(k)

  /** Перестановка: записать и оставить выбранным тот же пункт. */
  const reorder = (next: PromptSection[], orig?: PromptItem) => {
    void commit(next)
    if (orig) setKey(locate(next, orig) ?? key)
  }

  const removeItem = async (section: PromptSection, r: ResolvedItem) => {
    if (!r.base) {
      const ok = await confirm(t('Запросы к выделенному'), t('Удалить запрос «{title}»?', { title: r.preset.label }), [
        { id: 'delete', label: t('Удалить'), primary: true },
        { id: 'cancel', label: t('Отмена') },
      ])
      if (ok !== 'delete') return
    }
    const at = section.items.findIndex((i) => i.id === r.item.id)
    const next = sections.map((s) => (s.id === section.id ? { ...s, items: s.items.filter((i) => i.id !== r.item.id) } : s))
    await commit(next)
    setDraft(null)
    const left = next.find((s) => s.id === section.id)!.items
    setKey(left[Math.min(at, left.length - 1)] ? `i:${section.id}:${left[Math.min(at, left.length - 1)]!.id}` : `s:${section.id}`)
  }

  const removeSection = async (section: PromptSection, title: string) => {
    if (section.items.length) {
      const ok = await confirm(
        t('Запросы к выделенному'),
        t('Удалить раздел «{title}» вместе с запросами ({n})? Встроенные запросы из него можно будет вернуть из группы «Встроенные не в меню».', {
          title,
          n: section.items.length,
        }),
        [
          { id: 'delete', label: t('Удалить раздел'), primary: true },
          { id: 'cancel', label: t('Отмена') },
        ],
      )
      if (ok !== 'delete') return
    }
    const next = sections.filter((s) => s.id !== section.id)
    await commit(next)
    setDraft(null)
    setKey(firstKey(next))
  }

  const restoreItem = (section: PromptSection, r: ResolvedItem) => {
    setDraft(null)
    void commit(sections.map((s) => (s.id === section.id ? { ...s, items: s.items.map((i) => (i.id === r.item.id ? { id: i.id, ref: i.ref } : i)) } : s)))
  }

  /** Вернуть встроенный в раздел (по умолчанию — его исходный, если он есть, иначе первый). */
  const [returnTo, setReturnTo] = useState<string>('')
  const backToMenu = async (ref: string) => {
    const home = builtinPresets().find((p) => p.id === ref)?.group
    const sid = sections.some((s) => s.id === returnTo) ? returnTo : (sections.find((s) => s.key === home) ?? sections[0])?.id
    const target = sections.find((s) => s.id === sid)
    if (!target) return notify('warning', t('Сначала добавьте раздел'))
    if (target.items.length >= PROMPTS_MAX) return notify('warning', t('В разделе не больше {n} запросов', { n: PROMPTS_MAX }))
    const id = freeId(ref, new Set(target.items.map((i) => i.id)))
    await commit(sections.map((s) => (s.id === target.id ? { ...s, items: [...s.items, { id, ref }] } : s)))
    setKey(`i:${target.id}:${id}`)
  }

  const newItem = () => {
    const sid = selected && 'section' in selected ? selected.section.id : sections[0]?.id
    if (sid) pick(`n:${sid}`)
  }

  // --- экспорт, импорт, исходное меню ---

  const doExport = async (): Promise<boolean> => {
    try {
      const path = await invoke('dialog.saveText', {
        title: t('Экспорт запросов к выделенному'),
        defaultName: t('Запросы к выделенному'),
        text: JSON.stringify(exportDoc(sections), null, 2) + '\n',
        ext: 'json',
      })
      if (path) notify('info', t('Запросы сохранены в файл: {path}', { path }))
      return !!path
    } catch (e) {
      notify('error', (e as Error).message)
      return false
    }
  }

  const doImport = async () => {
    let picked: { name: string; text: string } | null
    try {
      picked = await invoke('dialog.openText', { title: t('Импорт запросов к выделенному'), ext: ['json'], maxBytes: PROMPTS_IMPORT_MAX_BYTES })
    } catch (e) {
      return notify('error', (e as Error).message)
    }
    if (!picked) return
    const name = basename(picked.name)
    let raw: unknown
    try {
      raw = JSON.parse(picked.text)
    } catch {
      return notify('error', t('Файл «{name}» не подходит: {reason}', { name, reason: t('не JSON') }))
    }
    const r = parseImport(raw, name.replace(/\.json$/i, ''))
    if ('error' in r) return notify('error', t('Файл «{name}» не подходит: {reason}', { name, reason: r.error }))
    const counts = `${tp(r.sections.length, '{n} раздел|{n} раздела|{n} разделов')}, ${tp(itemCount(r.sections), '{n} запрос|{n} запроса|{n} запросов')}`
    const how = await confirm(
      t('Импорт запросов к выделенному'),
      t('В файле «{name}»: {counts}. Дополнить текущее меню или заменить его содержимым файла?', { name, counts }),
      [
        { id: 'merge', label: t('Дополнить'), primary: true },
        { id: 'replace', label: t('Заменить') },
        { id: 'cancel', label: t('Отмена') },
      ],
      'cancel',
      t('Дополнить — добавить разделы и запросы, которых нет; что уже есть, не меняется. Заменить — меню станет таким, как в файле.'),
    )
    if (how === 'cancel') return
    let next = r.sections
    if (how === 'merge') {
      const m = mergeSections(sections, r.sections)
      next = m.sections
      notify('info', t('Добавлено запросов: {added}, пропущено повторов: {skipped}', { added: m.added, skipped: m.skipped }))
    } else notify('info', t('Меню заменено содержимым файла «{name}»', { name }))
    await commit(next)
    setDraft(null)
    setKey(firstKey(next))
  }

  const restoreDefaults = async () => {
    const r = await confirm(
      t('Восстановить по умолчанию'),
      t('Вернуть меню запросов к исходному виду? Свои разделы и запросы удалятся, правки встроенных отменятся. Запросы команды из папки проекта не меняются.'),
      [
        { id: 'restore', label: t('Восстановить'), primary: true },
        { id: 'export', label: t('Сначала экспорт…') },
        { id: 'cancel', label: t('Отмена') },
      ],
    )
    if (r === 'cancel') return
    if (r === 'export' && !(await doExport())) return
    await commit(null)
    setDraft(null)
    setKey(firstKey(effectiveSections(null)))
  }

  // --- перетаскивание: пункт — перед пунктом или в начало раздела, раздел — перед разделом или в конец ---

  const dragProps = (d: Drag) => ({
    draggable: true,
    onDragStart: (e: React.DragEvent) => {
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData('text/plain', d.kind === 'item' ? d.iid : d.sid)
      setDrag(d)
    },
    onDragEnd: () => {
      setDrag(null)
      setOver(null)
    },
  })
  const dropProps = (target: string, onDrop: (d: Drag) => void) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!drag) return
      e.preventDefault()
      if (over !== target) setOver(target)
    },
    onDragLeave: () => over === target && setOver(null),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault()
      const d = drag
      setDrag(null)
      setOver(null)
      if (d) onDrop(d)
    },
  })
  const origOf = (d: Drag) => (d.kind === 'item' ? sections.find((s) => s.id === d.sid)?.items.find((i) => i.id === d.iid) : undefined)
  const dropOnItem = (sid: string, iid: string) => (d: Drag) => {
    if (d.kind === 'item') reorder(moveItem(sections, d.sid, d.iid, sid, iid), origOf(d))
    else if (d.sid !== sid) reorder(moveSection(sections, d.sid, sid))
  }
  const dropOnSection = (sid: string) => (d: Drag) => {
    const first = sections.find((s) => s.id === sid)?.items[0]?.id
    if (d.kind === 'item') reorder(moveItem(sections, d.sid, d.iid, sid, first === d.iid ? undefined : first), origOf(d))
    else reorder(moveSection(sections, d.sid, sid))
  }

  const cls = (k: string, extra = '') => 'pe-item' + (key === k ? ' active' : '') + (over === k ? ' drop-before' : '') + extra

  return (
    <div className="prompts-editor">
      <div className="pe-list scroll-y">
        <div className="pe-list-actions">
          <button className="btn small pe-new" disabled={!sections.length} title={t('Новый запрос в выбранном разделе')} onClick={newItem}>
            <i className="codicon codicon-add" /> {t('Новый запрос')}
          </button>
          <button className="btn small pe-new-section" disabled={sections.length >= PROMPT_SECTIONS_MAX} onClick={() => pick('ns')}>
            <i className="codicon codicon-new-folder" /> {t('Новый раздел')}
          </button>
        </div>

        {resolved.map(({ section, title, items }) => {
          const sk = `s:${section.id}`
          return (
            <div key={section.id} className="pe-section" data-section={section.id}>
              <div
                className={'pe-section-head' + (key === sk ? ' active' : '') + (over === sk ? ' drop-before' : '')}
                role="button"
                tabIndex={0}
                data-key={sk}
                onClick={() => pick(sk)}
                onKeyDown={(e) => e.key === 'Enter' && pick(sk)}
                {...dragProps({ kind: 'section', sid: section.id })}
                {...dropProps(sk, dropOnSection(section.id))}
              >
                <i className="codicon codicon-gripper" />
                <span className="pe-item-label">{key === sk && draft?.title.trim() ? draft.title : title}</span>
                {section.key === QUICK_SECTION && <i className="codicon codicon-zap pe-quick" title={QUICK_HINT()} />}
                <span className="pe-count">{items.length}</span>
              </div>
              {items.map((r) => {
                const k = `i:${section.id}:${r.item.id}`
                return (
                  <button
                    key={r.item.id}
                    className={cls(k)}
                    data-key={k}
                    onClick={() => pick(k)}
                    {...dragProps({ kind: 'item', sid: section.id, iid: r.item.id })}
                    {...dropProps(k, dropOnItem(section.id, r.item.id))}
                  >
                    <i className={`codicon codicon-${r.preset.icon}`} />
                    <span className="pe-item-label">{r.preset.label}</span>
                    {(r.changed || r.item.files) && <span className="pe-item-note">{[r.changed ? t('изменён') : '', r.item.files ?? ''].filter(Boolean).join(' · ')}</span>}
                  </button>
                )
              })}
              {key === `n:${section.id}` && (
                <button className={cls(`n:${section.id}`)} data-key={`n:${section.id}`}>
                  <i className="codicon codicon-account" />
                  <span className="pe-item-label">{value.title.trim() || t('Новый запрос')}</span>
                </button>
              )}
              {!items.length && key !== `n:${section.id}` && (
                <div className={'pe-empty muted small' + (over === `e:${section.id}` ? ' drop-before' : '')} {...dropProps(`e:${section.id}`, dropOnSection(section.id))}>
                  {t('Пусто — перетащите сюда запрос или нажмите «Новый запрос»')}
                </div>
              )}
            </div>
          )
        })}
        {key === 'ns' && (
          <div className="pe-section-head active">
            <i className="codicon codicon-new-folder" />
            <span className="pe-item-label">{value.title.trim() || t('Новый раздел')}</span>
          </div>
        )}
        {drag?.kind === 'section' && (
          <div className={'pe-empty muted small' + (over === 'end' ? ' drop-before' : '')} {...dropProps('end', (d) => reorder(moveSection(sections, d.sid)))}>
            {t('В конец списка')}
          </div>
        )}

        {team.map((g, fi) => (
          <div key={g.root} className="pe-section">
            <div className="pe-group" title={projectPromptsPath(g.root)}>
              {t('Команда — {folder}', { folder: basename(g.root) })}
              <button className="icon-btn" title={t('Перечитать файл')} onClick={loadTeam}>
                <i className="codicon codicon-refresh" />
              </button>
            </div>
            {!g.r && <div className="pe-empty muted small">{t('Загрузка…')}</div>}
            {g.r?.status === 'ok' &&
              g.r.prompts.map((p, pi) => (
                <button key={pi} className={cls(`t:${fi}:${pi}`)} data-key={`t:${fi}:${pi}`} onClick={() => pick(`t:${fi}:${pi}`)}>
                  <i className="codicon codicon-organization" />
                  <span className="pe-item-label">{p.title}</span>
                  {p.files && <span className="pe-item-note">{p.files}</span>}
                </button>
              ))}
            {g.r?.status === 'none' && (
              <button className="link-btn pe-empty small" onClick={() => void openProjectPromptsFile(g.root)}>
                {t('Файла запросов нет — создать с примером')}
              </button>
            )}
            {g.r?.status === 'untrusted' && (
              <div className="pe-empty muted small">
                {t('Папка не доверена — запросы команды не читаются.')}{' '}
                <button
                  className="link-btn"
                  onClick={() =>
                    void invoke('trust.folder', { path: g.root }).then(
                      (x) => x.trusted && loadTeam(),
                      (e: Error) => notify('error', e.message),
                    )
                  }
                >
                  {t('Доверять папке…')}
                </button>
              </div>
            )}
            {g.r?.status === 'error' && (
              <button className="link-btn pe-empty small" title={g.r.message} onClick={() => openEditor('file', { path: projectPromptsPath(g.root), mode: 'source' })}>
                <i className="codicon codicon-warning" /> {t('Файл запросов проекта с ошибкой')}
              </button>
            )}
          </div>
        ))}

        {missing.length > 0 && (
          <div className="pe-section">
            <div className="pe-group">{t('Встроенные не в меню')}</div>
            {missing.map((p) => (
              <button key={p.id} className={cls(`m:${p.id}`, ' dim')} data-key={`m:${p.id}`} onClick={() => pick(`m:${p.id}`)}>
                <i className={`codicon codicon-${p.icon}`} />
                <span className="pe-item-label">{p.label}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="pe-form scroll-y">
        <div className="pe-head">
          <h1>{t('Запросы к выделенному')}</h1>
          <div className="pe-toolbar">
            <button className="btn small" onClick={() => void doImport()}>
              <i className="codicon codicon-cloud-download" /> {t('Импорт…')}
            </button>
            <button className="btn small" onClick={() => void doExport()}>
              <i className="codicon codicon-cloud-upload" /> {t('Экспорт…')}
            </button>
            <button className="btn small" onClick={() => void restoreDefaults()}>
              <i className="codicon codicon-discard" /> {t('Восстановить по умолчанию')}
            </button>
          </div>
        </div>
        <p className="muted small">
          {t('Пункты меню «Спросить ИИ о выделенном» ({key}) по разделам. Порядок — стрелками или перетаскиванием. Фрагмент, путь к файлу и номера строк приложение допишет к запросу само.', { key: formatKey('mod+i') })}
        </p>

        {!selected ? (
          <p className="muted">{t('Выберите запрос или раздел слева')}</p>
        ) : isSection ? (
          <>
            <div className="pe-kind muted small">
              {selected.kind === 'new-section'
                ? t('Новый раздел: в меню он появится, когда в нём будет хотя бы один запрос')
                : t('Раздел меню: {n}', { n: tp(selected.section.items.length, '{n} запрос|{n} запроса|{n} запросов') })}
            </div>
            {selected.kind === 'section' && selected.section.key === QUICK_SECTION && (
              <div className="pe-quick-note small">
                <i className="codicon codicon-zap" /> {t('Быстрое меню: запросы этого раздела видны и в меню правой кнопки над выделением — в редакторе, в просмотре Markdown и в диффе. Так остаётся и после переименования раздела.')}
              </div>
            )}
            <label className="pe-field">
              <span>{t('Название раздела')}</span>
              <input className="input" maxLength={80} value={value.title} autoFocus={selected.kind === 'new-section'} onChange={(e) => set({ title: e.target.value })} />
            </label>
            <div className="pe-actions">
              <button className="btn primary small" disabled={!(dirty || selected.kind === 'new-section') || !valid} onClick={() => void save()}>
                {selected.kind === 'new-section' ? t('Добавить раздел') : t('Сохранить')}
              </button>
              <button className="btn small" disabled={!dirty} onClick={() => setDraft(null)}>
                {t('Отменить правку')}
              </button>
              <span className="pe-spacer" />
              {selected.kind === 'section' && (
                <>
                  <button className="btn small" title={t('Выше')} disabled={selected.index === 0} onClick={() => reorder(stepSection(sections, selected.section.id, -1))}>
                    <i className="codicon codicon-arrow-up" />
                  </button>
                  <button
                    className="btn small"
                    title={t('Ниже')}
                    disabled={selected.index === sections.length - 1}
                    onClick={() => reorder(stepSection(sections, selected.section.id, 1))}
                  >
                    <i className="codicon codicon-arrow-down" />
                  </button>
                  <button className="btn small" onClick={() => pick(`n:${selected.section.id}`)}>
                    <i className="codicon codicon-add" /> {t('Запрос в раздел')}
                  </button>
                  <button className="btn small" onClick={() => void removeSection(selected.section, resolved[selected.index]!.title)}>
                    <i className="codicon codicon-trash" /> {t('Удалить раздел')}
                  </button>
                </>
              )}
            </div>
          </>
        ) : (
          <>
            <div className="pe-kind muted small">
              {selected.kind === 'new-item' && t('Новый запрос в разделе «{section}»', { section: resolved.find((r) => r.section.id === selected.section.id)!.title })}
              {selected.kind === 'item' &&
                (!selected.r.base
                  ? t('Свой запрос: виден только вам')
                  : selected.r.changed
                    ? t('Встроенный запрос, изменён вами')
                    : t('Встроенный запрос: пока вы его не меняли, текст следует языку окна и обновляется с версией приложения'))}
              {selected.kind === 'missing' && t('Встроенный запрос, которого нет в меню')}
              {selected.kind === 'team' && t('Запрос команды из {file}: общий для всех, кто открыл папку; правится в файле', { file: '.efpat/prompts.json' })}
            </div>
            {(selected.kind === 'item' || selected.kind === 'new-item') && selected.section.key === QUICK_SECTION && (
              <div className="pe-quick-note small">
                <i className="codicon codicon-zap" /> {t('В быстром меню: виден и в меню правой кнопки над выделением')}
              </div>
            )}
            {selected.kind === 'item' && (
              <label className="pe-field">
                <span>{t('Раздел')}</span>
                <select
                  className="select pe-section-select"
                  value={selected.section.id}
                  onChange={(e) => reorder(moveItem(sections, selected.section.id, selected.r.item.id, e.target.value), selected.r.item)}
                >
                  {resolved.map((r) => (
                    <option key={r.section.id} value={r.section.id}>
                      {r.title}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="pe-field">
              <span>{t('Название в меню')}</span>
              <input className="input" maxLength={80} value={value.title} readOnly={readOnly} onChange={(e) => set({ title: e.target.value })} />
            </label>
            <label className="pe-field">
              <span>{t('Текст запроса')}</span>
              <textarea
                className="input pe-text"
                rows={8}
                maxLength={4000}
                value={value.text}
                readOnly={readOnly}
                placeholder={t('Что сделать с выделенным. Например: «Проверь, что у каждого шага есть исполнитель, данные и обработка ошибок; ответь таблицей»')}
                onChange={(e) => set({ text: e.target.value })}
              />
            </label>
            {selected.kind !== 'missing' && (
              <label className="pe-field">
                <span>{t('Для каких файлов')}</span>
                <input className="input" maxLength={200} value={value.files} readOnly={readOnly} placeholder={t('все файлы')} onChange={(e) => set({ files: e.target.value })} />
                <span className="muted small">{t('Маски через запятую: {name} — по имени в любой папке, {path} — по пути от корня папки проекта', { name: '*.md', path: PATH_MASK })}</span>
              </label>
            )}
            <label className="toolbar-check pe-check">
              <input type="checkbox" checked={value.edits} disabled={readOnly} onChange={(e) => set({ edits: e.target.checked })} /> {t('Агент правит файл')}
              <span className="muted small">{t('Агент меняет только выделенные строки; чат без файлов вернёт исправленный фрагмент')}</span>
            </label>

            <div className="pe-actions">
              {!readOnly && (
                <>
                  <button className="btn primary small" disabled={!(dirty || selected.kind === 'new-item') || !valid} onClick={() => void save()}>
                    {selected.kind === 'new-item' ? t('Добавить') : t('Сохранить')}
                  </button>
                  <button className="btn small" disabled={!dirty} onClick={() => setDraft(null)}>
                    {t('Отменить правку')}
                  </button>
                </>
              )}
              <span className="pe-spacer" />
              {selected.kind === 'item' && (
                <>
                  <button className="btn small" title={t('Выше')} onClick={() => reorder(stepItem(sections, selected.section.id, selected.r.item.id, -1), selected.r.item)}>
                    <i className="codicon codicon-arrow-up" />
                  </button>
                  <button className="btn small" title={t('Ниже')} onClick={() => reorder(stepItem(sections, selected.section.id, selected.r.item.id, 1), selected.r.item)}>
                    <i className="codicon codicon-arrow-down" />
                  </button>
                  {selected.r.changed && (
                    <button className="btn small" onClick={() => restoreItem(selected.section, selected.r)}>
                      <i className="codicon codicon-discard" /> {t('Вернуть исходный')}
                    </button>
                  )}
                  <button className="btn small" onClick={() => void removeItem(selected.section, selected.r)}>
                    <i className="codicon codicon-trash" /> {selected.r.base ? t('Убрать из меню') : t('Удалить')}
                  </button>
                </>
              )}
              {selected.kind === 'missing' && (
                <>
                  <select
                    className="select pe-section-select"
                    value={sections.some((s) => s.id === returnTo) ? returnTo : ''}
                    onChange={(e) => setReturnTo(e.target.value)}
                    title={t('В какой раздел вернуть')}
                  >
                    <option value="">{t('В исходный раздел')}</option>
                    {resolved.map((r) => (
                      <option key={r.section.id} value={r.section.id}>
                        {r.title}
                      </option>
                    ))}
                  </select>
                  <button className="btn small" disabled={!sections.length} onClick={() => void backToMenu(selected.ref)}>
                    <i className="codicon codicon-eye" /> {t('Вернуть в меню')}
                  </button>
                </>
              )}
              {selected.kind === 'team' && (
                <button className="btn small" onClick={() => openEditor('file', { path: projectPromptsPath(selected.root), mode: 'source' })}>
                  <i className="codicon codicon-go-to-file" /> {t('Открыть файл')}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

// «Спросить ИИ о выделенном» (Ctrl+I, меню правой кнопки, кнопка у выделения): запрос → куда отправить → текст в
// поле ввода чата. Отправляет человек сам (решение пользователя 12.11.2026): видно, что уйдёт модели, можно дописать.
// Выделенное в файле — с путём и строками;
// в ленте чата или транскрипта (17.11.2026) — фрагментом переписки, по умолчанию в поле ввода этого же чата.
import type { ProviderKind } from '@efpat/shared/agent'
import { t } from '@efpat/shared/i18n'
import { matchesFiles } from '@efpat/shared/prompts'
import { getDockApi, getEditorType, openEditor, type PanelMeta } from '../editors/registry'
import type { ChatParams } from '../editors/chat/ChatEditor'
import { composerChats, insertIntoComposer } from '../chat/composerBus'
import { getChat } from '../chat/store'
import { newChat } from '../chat/commands'
import { getDoc, saveDoc } from '../files/documents'
import { invoke } from '../ipc'
import { basename, dirname } from '../files/paths'
import { notify } from '../state/notify'
import { askText, confirm } from '../workbench/Dialogs'
import { useQuickInput, type QuickItem } from '../workbench/quickStore'
import type { MenuEntry } from '../workbench/ContextMenu'
import { registerCommands } from '../commands/registry'
import { buildChatSelectionPrompt, buildSelectionPrompt, type AnySelection, type ChatSelection, type SelectionTask, type TextSelection } from './prompt'
import type { SelectionPreset } from './presets'
import { menuPresets, openPromptsEditor, projectPrompts, projectPromptsPath, quickPresets, relativeTo, teamPreset, workspaceRootOf } from './custom'
import { activeSelection } from './registry'
import { formatKey } from '../commands/keybindings'

export interface ChatTarget {
  id: string
  title: string
  provider: ProviderKind
  fileAccess: boolean
  cwd?: string
}

/** Последний выбранный чат — первым в списке «Куда отправить?» ('new' — новый чат). */
let lastTarget: string | null = null
/** То же для фрагментов чата ('here' — этот же чат, по умолчанию). */
let lastChatTarget = 'here'

/** Открытые чаты с полем ввода: заголовок вкладки, провайдер, видит ли файлы. */
function openChats(): ChatTarget[] {
  const out: ChatTarget[] = []
  for (const id of composerChats()) {
    const panel = getDockApi()?.panels.find((p) => {
      const type = (p.params as PanelMeta | undefined)?.__type
      return !!type && getEditorType(type)?.chatOf?.(p.params as never) === id
    })
    const params = panel?.params as Partial<ChatParams> | undefined
    const info = getChat(id).info
    const provider = info?.provider ?? params?.provider
    if (!provider) continue
    const fileAccess = info ? info.caps.fileAccess !== 'none' : provider === 'claude-subscription' || params?.surface === 'agent'
    out.push({ id, title: panel?.title ?? t('Чат'), provider, fileAccess, cwd: info?.cwd ?? params?.cwd })
  }
  return out
}

/** Папка рабочей области, в которой лежит файл (для нового чата), иначе папка файла. */
const folderOf = (path: string): string => workspaceRootOf(path) ?? dirname(path)

/** Папка для нового чата: у файла с сервера Git её нет — новый чат откроется в первой папке рабочей области. */
const chatFolderOf = (s: TextSelection): string | undefined => (s.server ? undefined : folderOf(s.path))

const rangeLabel = (s: TextSelection) => (s.startLine === s.endLine ? t('строка {a}', { a: s.startLine }) : t('строки {a}–{b}', { a: s.startLine, b: s.endLine }))

/** Сценарий целиком: выделение активной вкладки (или переданное) → запрос → куда → текст в поле ввода. */
export function askAboutSelection(sel?: AnySelection | null, preset?: SelectionPreset): void {
  const s = sel ?? activeSelection()
  if (!s) {
    notify('info', t('Выделите текст в файле или в чате — затем {key} или правая кнопка → «Спросить ИИ о выделенном»', { key: formatKey('mod+i') }))
    return
  }
  if (s.kind === 'chat') {
    if (preset) pickChatTarget(s, preset)
    else pickChatPreset(s)
  } else if (preset) pickTarget(s, preset)
  else pickPreset(s)
}

/** Папка рабочей области, в которой лежит папка чата (или она сама). */
const rootOfDir = (dir: string | undefined) => (dir ? workspaceRootOf(dir, true) : null)

/** Фрагменту чата и файлу с сервера Git не подходят запросы, которым агент читает весь документ: файла на диске нет. */
const withoutFile = (p: SelectionPreset) => !p.needsFile

/**
 * Командные запросы папки: подходящие файлу `rel` (null — фрагмент чата: только без маски файлов), а если файл не
 * прочитан — строка с причиной и действием; `again` — открыть меню заново после «Доверять папке…».
 */
async function teamItems(root: string | null, rel: string | null, toItem: (p: SelectionPreset) => QuickItem, again: () => void): Promise<QuickItem[]> {
  if (!root) return []
  const r = await projectPrompts(root)
  const group = t('Команда (папка проекта)')
  if (r.status === 'ok') return r.prompts.filter((p) => (rel === null ? !p.files?.trim() : matchesFiles(p.files, rel))).map((p) => toItem(teamPreset(p)))
  if (r.status === 'untrusted')
    return [
      {
        id: 'team-untrusted',
        label: t('Запросы проекта не загружены: папка не доверена'),
        description: t('Доверять папке…'),
        icon: 'shield',
        group,
        run: () =>
          void invoke('trust.folder', { path: r.root }).then(
            (x) => x.trusted && again(),
            (e: Error) => notify('error', e.message),
          ),
      },
    ]
  if (r.status === 'error')
    return [{ id: 'team-error', label: t('Файл запросов проекта с ошибкой'), description: r.message, icon: 'warning', group, run: () => openEditor('file', { path: projectPromptsPath(root), mode: 'source' }) }]
  return []
}

function pickPreset(s: TextSelection): void {
  const toItem = (p: SelectionPreset): QuickItem => ({
    id: p.id,
    label: p.label,
    icon: p.icon,
    description: p.edits ? t('правит выделенное') : p.needsFile ? t('нужен агент: читает весь файл') : undefined,
    group: p.group,
    run: () => pickTarget(s, p),
  })
  const custom: QuickItem = {
    id: 'custom',
    label: t('Свой запрос…'),
    icon: 'comment',
    group: t('Свой'),
    run: () =>
      void askText(t('Свой запрос'), t('Что сделать с выделенным ({file}, {range})?', { file: basename(s.path), range: rangeLabel(s) }), '', undefined, {
        multiline: true,
      }).then((text) => {
        if (text?.trim()) pickTarget(s, { id: 'custom', label: t('Запрос'), text, edits: false, icon: 'comment', group: 'general' })
      }),
  }
  const manage: QuickItem = { id: 'manage', label: t('Настроить запросы…'), icon: 'settings-gear', group: t('Свой'), run: openPromptsEditor }
  const rel = relativeTo(workspaceRootOf(s.path), s.path)
  useQuickInput.getState().showPick({
    placeholder: t('Что сделать с выделенным? {file}, {range}', { file: basename(s.path), range: rangeLabel(s) }),
    // командные — с диска через main: список открывается сразу, пока файл читается
    items: teamItems(workspaceRootOf(s.path), rel, toItem, () => pickPreset(s)).then((team) => [...team, ...menuPresets(rel).filter((p) => !s.server || withoutFile(p)).map(toItem), custom, manage]),
  })
}

/** Меню запросов к фрагменту чата: те же разделы, но без запросов с маской файлов и тех, кому нужен весь документ. */
function pickChatPreset(s: ChatSelection): void {
  const toItem = (p: SelectionPreset): QuickItem => ({ id: p.id, label: p.label, icon: p.icon, group: p.group, run: () => pickChatTarget(s, p) })
  const custom: QuickItem = {
    id: 'custom',
    label: t('Свой запрос…'),
    icon: 'comment',
    group: t('Свой'),
    run: () =>
      void askText(t('Свой запрос'), t('Что сделать с выделенным фрагментом чата?'), '', undefined, { multiline: true }).then((text) => {
        if (text?.trim()) pickChatTarget(s, { id: 'custom', label: t('Запрос'), text, edits: false, icon: 'comment', group: 'general' })
      }),
  }
  const manage: QuickItem = { id: 'manage', label: t('Настроить запросы…'), icon: 'settings-gear', group: t('Свой'), run: openPromptsEditor }
  useQuickInput.getState().showPick({
    placeholder: t('Что сделать с выделенным? Фрагмент чата «{title}»', { title: s.title }),
    items: teamItems(rootOfDir(s.cwd), null, toItem, () => pickChatPreset(s)).then((team) => [
      ...team,
      ...menuPresets('').filter(withoutFile).map(toItem),
      custom,
      manage,
    ]),
  })
}

/** Куда отправить фрагмент чата: этот же чат (по умолчанию), новый чат с агентом, другие открытые чаты. */
function pickChatTarget(s: ChatSelection, p: SelectionPreset): void {
  const others = openChats().filter((c) => c.id !== s.here?.chatId)
  if (!s.here && !others.length) return deliverChat(s, p, null)
  const items: QuickItem[] = [
    ...(s.here ? [{ id: 'here', label: t('Этот чат'), description: t('в поле ввода под перепиской'), icon: 'comment', run: () => deliverChat(s, p, 'here') }] : []),
    { id: 'new', label: t('Новый чат с агентом'), description: s.cwd, icon: 'add', run: () => deliverChat(s, p, null) },
    ...others.map((c) => ({ id: c.id, label: c.title, icon: 'comment-discussion', run: () => deliverChat(s, p, c) })),
  ]
  useQuickInput.getState().showPick({
    placeholder: t('Куда отправить «{task}»?', { task: p.label }),
    items,
    activeId: items.some((i) => i.id === lastChatTarget) ? lastChatTarget : items[0]!.id,
  })
}

function deliverChat(s: ChatSelection, p: SelectionPreset, chat: ChatTarget | 'here' | null): void {
  const built = buildChatSelectionPrompt(s, { title: p.label, text: p.text, edits: p.edits }, chat === 'here')
  if ('error' in built) return void notify('warning', t('Фрагмент слишком большой: выделите меньше.'))
  if (chat === 'here' && s.here) {
    lastChatTarget = 'here'
    s.here.insert(built.text)
    return
  }
  const target = chat === 'here' ? null : chat
  lastChatTarget = target?.id ?? 'new'
  insertText(target, target?.cwd ?? s.cwd, built.text)
}

/**
 * Меню правой кнопки над выделением (просмотр Markdown, лента чата и транскрипта): «Спросить ИИ о выделенном…»,
 * быстрое меню — раздел «Общие» редактора запросов, «Копировать». У Monaco меню своё (`monaco.ts`).
 */
export function selectionMenu(s: AnySelection): MenuEntry[] {
  const presets =
    s.kind === 'chat' ? quickPresets('').filter(withoutFile) : quickPresets(relativeTo(workspaceRootOf(s.path), s.path)).filter((p) => !s.server || withoutFile(p))
  const shown = window.getSelection()?.toString() ?? ''
  return [
    { label: t('Спросить ИИ о выделенном…'), icon: 'sparkle', keybinding: formatKey('mod+i'), run: () => askAboutSelection(s) },
    ...(presets.length ? [{ separator: true } as const] : []),
    ...presets.map((p) => ({ label: p.label, icon: p.icon, run: () => askAboutSelection(s, p) })),
    { separator: true },
    { label: t('Копировать'), icon: 'copy', run: () => void navigator.clipboard.writeText(shown) },
  ]
}

/**
 * Куда отправить: открытые чаты (без Grok; `needsFile` — только видящие файлы) и «Новый чат с агентом» в `cwd`.
 * Нет открытых — сразу новый. Общий для выделения и диффа.
 */
export function pickChat(task: string, cwd: string | undefined, needsFile: boolean, onChosen: (chat: ChatTarget | null) => void): void {
  const chats = openChats().filter((c) => !needsFile || c.fileAccess)
  if (!chats.length) return onChosen(null)
  const items: QuickItem[] = [
    { id: 'new', label: t('Новый чат с агентом'), description: cwd, icon: 'add', run: () => onChosen(null) },
    ...chats.map((c) => ({
      id: c.id,
      label: c.title,
      icon: 'comment-discussion',
      description: c.fileAccess ? t('агент: видит файлы папки') : t('чат: получит только этот фрагмент'),
      run: () => onChosen(c),
    })),
  ]
  useQuickInput.getState().showPick({
    placeholder: t('Куда отправить «{task}»?', { task }),
    items,
    activeId: lastTarget && items.some((i) => i.id === lastTarget) ? lastTarget : chats[0]!.id,
  })
}

/** Текст — в поле ввода чата или нового чата в `cwd` (null; без папки — первая папка рабочей области); не открылся — в
 * буфер обмена. Отправляет человек. */
export function insertText(chat: ChatTarget | null, cwd: string | undefined, text: string): void {
  lastTarget = chat?.id ?? 'new'
  if (chat ? insertIntoComposer(chat.id, text) : newChat(cwd, text)) return
  void navigator.clipboard.writeText(text)
  notify('info', t('Чат не открылся — запрос скопирован в буфер обмена'))
}

const TOO_BIG = () => t('Фрагмент слишком большой для чата без доступа к файлам: выделите меньше или отправьте агенту.')

function pickTarget(s: TextSelection, p: SelectionPreset): void {
  pickChat(p.label, chatFolderOf(s), !!p.needsFile, (chat) => void deliver(s, p, chat))
}

/** Текст — в поле ввода выбранного чата или нового (null): отправляет человек сам. */
async function deliver(s: TextSelection, p: SelectionPreset, chat: ChatTarget | null): Promise<void> {
  let sel = s
  // правка файла агентом по несохранённому тексту разошлась бы с диском: сначала сохранить
  if (p.edits && s.dirty && !s.readOnly && !s.version && (chat?.fileAccess ?? true)) {
    const r = await confirm(t('Спросить ИИ о выделенном'), t('В «{file}» есть несохранённые правки. Агент правит файл на диске — сохранить его сейчас?', { file: basename(s.path) }), [
      { id: 'save', label: t('Сохранить и продолжить'), primary: true },
      { id: 'cancel', label: t('Отмена') },
    ])
    if (r !== 'save') return
    const doc = getDoc(s.path)
    if (!doc || !(await saveDoc(doc))) return
    sel = { ...s, dirty: false }
  }
  const cwd = chat?.cwd ?? chatFolderOf(s)
  const task: SelectionTask = { title: p.label, text: p.text, edits: p.edits }
  const built = buildSelectionPrompt(sel, task, { fileAccess: chat?.fileAccess ?? true, cwd })
  if ('error' in built) return void notify('warning', TOO_BIG())
  insertText(chat, cwd, built.text)
}

export function registerSelectionCommands(): () => void {
  return registerCommands([
    { id: 'ai.askSelection', title: t('Спросить ИИ о выделенном…'), category: t('ИИ'), icon: 'sparkle', run: () => askAboutSelection() },
    { id: 'ai.selectionPrompts', title: t('Запросы к выделенному: настроить…'), category: t('ИИ'), icon: 'settings-gear', run: openPromptsEditor },
  ])
}

import type { FunctionComponent, ReactNode } from 'react'
import type { DockviewApi, DockviewPanelApi, IDockviewPanel, DockviewGroupPanel } from 'dockview-react'
import { create } from 'zustand'
import { t } from '@efpat/shared/i18n'
import type { TabGroupMeta } from './tabGroups'
import type { ModuleId } from '../modules/types'

/** Отметка «!» на вкладке: ждёт действия, ошибка, «ответил — не прочитано». */
export interface TabAttention {
  kind: 'action' | 'error' | 'done'
  text: string
}

export interface EditorProps<P> {
  params: P
  panelId: string
  api: DockviewPanelApi
}

/** Тип вкладки редактора: файл, чат, транскрипт, поиск, настройки… */
export interface EditorTypeDef<P = any> {
  id: string
  component: FunctionComponent<EditorProps<P>>
  /** уникальный ключ ресурса внутри типа: одна вкладка на ресурс */
  resourceKey: (p: P) => string
  title: (p: P) => string
  icon: (p: P) => string
  /** цвет значка (тип файла) */
  iconColor?: (p: P) => string | undefined
  /** свой значок на вкладке вместо codicon (модель чата); undefined — обычный icon */
  tabIcon?: (p: P) => ReactNode | undefined
  /** 'always' — не размонтировать при скрытии (iframe, живые потоки) */
  renderer?: 'always' | 'onlyWhenVisible'
  /** подсказка при наведении на вкладку */
  tooltip?: (p: P) => string
  /** чат вкладки: ждёт ответа или кончился ошибкой — на вкладке «!» */
  chatOf?: (p: P) => string | undefined
  /**
   * своя отметка «!» вкладки (не чат движка — например, чат раздела «Агенты»): `use` — хук для самой вкладки,
   * `now` — мгновенное значение для списков (вызывается вне React)
   */
  attention?: { use: (p: P) => TabAttention | null; now: (p: P) => TabAttention | null }
  /** вкладка модуля: модуль выключен — вместо неё заглушка (тип остаётся, иначе раскладка с ней не восстановится) */
  module?: ModuleId
  /** вкладку закрыли (или раскладку сменили) — освободить ресурсы */
  onClose?: (p: P) => void
}

/** Служебные поля, которые хранятся в params панели dockview. */
export interface PanelMeta {
  __type: string
  __preview?: boolean
  /** прикреплена, как в Chrome: узкая (только значок), слева в группе, массовое закрытие её не трогает */
  __pinned?: boolean
  /** группа вкладок, как в Chrome (editors/tabGroups.ts) */
  __tabGroup?: TabGroupMeta
}

export const isPinned = (p: IDockviewPanel) => !!(p.params as PanelMeta | undefined)?.__pinned

const types = new Map<string, EditorTypeDef>()

export function registerEditorType<P>(def: EditorTypeDef<P>): void {
  types.set(def.id, def as EditorTypeDef)
}

export function getEditorType(id: string): EditorTypeDef | undefined {
  return types.get(id)
}

export function editorTypes(): EditorTypeDef[] {
  return [...types.values()]
}

/** Несохранённые изменения вкладок (ключ — id панели). */
interface EditorStateStore {
  dirty: Record<string, boolean>
  setDirty: (panelId: string, dirty: boolean) => void
  /** обработчики сохранения, которые регистрируют редакторы */
  savers: Record<string, () => Promise<boolean>>
  setSaver: (panelId: string, saver: (() => Promise<boolean>) | null) => void
}

export const useEditorState = create<EditorStateStore>((set) => ({
  dirty: {},
  setDirty: (panelId, dirty) =>
    set((s) => (s.dirty[panelId] === dirty ? s : { dirty: { ...s.dirty, [panelId]: dirty } })),
  savers: {},
  setSaver: (panelId, saver) =>
    set((s) => {
      const savers = { ...s.savers }
      if (saver) savers[panelId] = saver
      else delete savers[panelId]
      return { savers }
    }),
}))

let dockApi: DockviewApi | null = null
const closedStack: { type: string; params: Record<string, unknown> }[] = []

export function setDockApi(api: DockviewApi | null): void {
  dockApi = api
}

export function getDockApi(): DockviewApi | null {
  return dockApi
}

export function panelId(type: string, params: unknown): string {
  const def = types.get(type)
  if (!def) throw new Error(t('Неизвестный тип вкладки: {type}', { type }))
  return `${type}:${def.resourceKey(params)}`
}

export interface OpenOptions {
  /** вкладка-превью: заменяется следующим одиночным открытием в этой группе */
  preview?: boolean
  /** открыть в группе справа */
  side?: boolean
  /** не активировать */
  inactive?: boolean
}

export function openEditor<P extends object>(type: string, params: P, opts: OpenOptions = {}): IDockviewPanel | undefined {
  const api = dockApi
  const def = types.get(type)
  if (!api || !def) return undefined
  const id = panelId(type, params)
  const existing = api.getPanel(id)
  if (existing) {
    if (!opts.preview && (existing.params as PanelMeta | undefined)?.__preview) pinEditor(existing)
    if (!opts.inactive) existing.api.setActive()
    return existing
  }
  const fullParams = { ...params, __type: type, __preview: !!opts.preview }
  const base = {
    id,
    component: type,
    params: fullParams,
    title: def.title(params),
    renderer: def.renderer ?? 'onlyWhenVisible',
    inactive: opts.inactive,
  } as const

  const group = api.activeGroup
  if (opts.side || !group) {
    return api.addPanel(group ? { ...base, position: { referenceGroup: group, direction: 'right' } } : base)
  }
  if (opts.preview) {
    const prev = group.panels.find((p) => (p.params as PanelMeta | undefined)?.__preview)
    if (prev && !useEditorState.getState().dirty[prev.id]) {
      const index = group.panels.indexOf(prev)
      const panel = api.addPanel({ ...base, position: { referenceGroup: group, index } })
      prev.api.close()
      return panel
    }
  }
  const active = group.activePanel
  // новая вкладка — не между прикреплёнными
  const index = Math.max(active ? group.panels.indexOf(active) + 1 : group.panels.length, group.panels.filter(isPinned).length)
  return api.addPanel({ ...base, position: { referenceGroup: group, index } })
}

export function pinEditor(panel: IDockviewPanel): void {
  const params = panel.params as PanelMeta | undefined
  if (params?.__preview) panel.api.updateParameters({ ...params, __preview: false })
}

/** Прикрепить (вкладка уезжает влево, за другие прикреплённые) или открепить (встаёт сразу за ними). */
export function setPinned(panel: IDockviewPanel, pinned: boolean): void {
  const params = panel.params as PanelMeta
  // прикреплённая вкладка в группу не входит (как в Chrome)
  panel.api.updateParameters({ ...params, __pinned: pinned, __preview: false, ...(pinned ? { __tabGroup: undefined } : {}) })
  const group = panel.group
  const others = group.panels.filter((p) => p !== panel && isPinned(p)).length
  panel.api.moveTo({ group, index: others })
}

/** Закрыть вкладку с вопросом о несохранённых изменениях. */
export async function closeEditor(panel: IDockviewPanel | undefined, confirmDirty = true): Promise<boolean> {
  if (!panel) return false
  const st = useEditorState.getState()
  if (confirmDirty && st.dirty[panel.id]) {
    const answer = await askSave(panel.title ?? panel.id)
    if (answer === 'cancel') return false
    if (answer === 'save') {
      const ok = await st.savers[panel.id]?.()
      if (!ok) return false
    }
  }
  const params = panel.params as (PanelMeta & Record<string, unknown>) | undefined
  if (params?.__type) {
    const { __preview: _p, ...rest } = params
    closedStack.push({ type: params.__type, params: rest })
    if (closedStack.length > 30) closedStack.shift()
  }
  st.setDirty(panel.id, false)
  st.setSaver(panel.id, null)
  panel.api.close()
  return true
}

export async function closeGroup(group: DockviewGroupPanel | undefined): Promise<void> {
  if (!group) return
  for (const p of group.panels.filter((x) => !isPinned(x))) if (!(await closeEditor(p))) return
}

export function reopenClosed(): void {
  const last = closedStack.pop()
  if (last) openEditor(last.type, last.params)
}

// --- диалог «Сохранить изменения?» живёт в оболочке; здесь — точка подключения ---
type AskSave = (title: string) => Promise<'save' | 'discard' | 'cancel'>
let askSaveImpl: AskSave = async () => 'discard'
export function setAskSave(fn: AskSave): void {
  askSaveImpl = fn
}
function askSave(title: string): Promise<'save' | 'discard' | 'cancel'> {
  return askSaveImpl(title)
}

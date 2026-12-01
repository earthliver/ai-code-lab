import type { DockviewGroupPanel, IDockviewPanel } from 'dockview-react'
import { t } from '@efpat/shared/i18n'
import { askText } from '../workbench/Dialogs'
import { useQuickInput } from '../workbench/quickStore'
import { closeEditor, isPinned, type PanelMeta } from './registry'

/**
 * Группы вкладок, как в Chrome: цветной ярлык с названием перед первой вкладкой группы, цветная черта у вкладок,
 * сворачивание щелчком по ярлыку. Группа живёт в параметрах каждой своей вкладки (`__tabGroup`) — переживает
 * перезапуск вместе с раскладкой, отдельного хранилища нет. Вкладки группы стоят подряд внутри одной группы dockview.
 */
export interface TabGroupMeta {
  id: string
  name: string
  /** номер цвета: токены --c-graph-1…8 (светлый и тёмный вариант — в теме) */
  color: number
  collapsed?: boolean
}

export const TAB_GROUP_COLORS: { n: number; label: string }[] = [
  { n: 1, label: t('Синий') },
  { n: 5, label: t('Красный') },
  { n: 2, label: t('Жёлтый') },
  { n: 6, label: t('Зелёный') },
  { n: 4, label: t('Фиолетовый') },
  { n: 3, label: t('Бирюзовый') },
]

export const tabGroupOf = (p: IDockviewPanel): TabGroupMeta | undefined => (p.params as PanelMeta | undefined)?.__tabGroup

const members = (group: DockviewGroupPanel, id: string) => group.panels.filter((p) => tabGroupOf(p)?.id === id)

/** Существующие группы этой группы dockview — по порядку вкладок. */
export function tabGroupsIn(group: DockviewGroupPanel): TabGroupMeta[] {
  const seen = new Map<string, TabGroupMeta>()
  for (const p of group.panels) {
    const g = tabGroupOf(p)
    if (g && !seen.has(g.id)) seen.set(g.id, g)
  }
  return [...seen.values()]
}

/** Первая вкладка группы — на ней ярлык. */
export function isGroupHead(panel: IDockviewPanel): boolean {
  const g = tabGroupOf(panel)
  if (!g) return false
  const list = panel.group.panels
  const i = list.indexOf(panel)
  return i <= 0 || tabGroupOf(list[i - 1]!)?.id !== g.id
}

export function tabGroupLabel(g: TabGroupMeta): string {
  return g.name || (TAB_GROUP_COLORS.find((c) => c.n === g.color)?.label ?? '')
}

function setMeta(panel: IDockviewPanel, meta: TabGroupMeta | undefined): void {
  panel.api.updateParameters({ ...(panel.params as PanelMeta), __tabGroup: meta })
}

/** Обновить группу у всех её вкладок (имя, цвет, свёрнута). */
export function updateTabGroup(group: DockviewGroupPanel, id: string, patch: Partial<TabGroupMeta>): void {
  for (const p of members(group, id)) setMeta(p, { ...tabGroupOf(p)!, ...patch })
}

/** Вкладка в группу: встаёт сразу за последней вкладкой группы. */
export function addToTabGroup(panel: IDockviewPanel, meta: TabGroupMeta): void {
  const group = panel.group
  const own = members(group, meta.id).filter((p) => p !== panel)
  updateTabGroup(group, meta.id, { collapsed: false })
  setMeta(panel, { ...meta, collapsed: false })
  const last = own[own.length - 1]
  if (!last) return
  const from = group.panels.indexOf(panel)
  const to = group.panels.indexOf(last)
  panel.api.moveTo({ group, index: from < to ? to : to + 1 })
}

export async function newTabGroup(panel: IDockviewPanel): Promise<void> {
  const name = await askText(t('Новая группа вкладок'), t('Название группы (можно оставить пустым)'), '')
  if (name === null) return
  const used = new Set(tabGroupsIn(panel.group).map((g) => g.color))
  const color = (TAB_GROUP_COLORS.find((c) => !used.has(c.n)) ?? TAB_GROUP_COLORS[0]!).n
  addToTabGroup(panel, { id: `tg-${Date.now().toString(36)}`, name: name.trim().slice(0, 60), color })
}

/** Убрать из группы: вкладка встаёт сразу за группой. */
export function removeFromTabGroup(panel: IDockviewPanel): void {
  const g = tabGroupOf(panel)
  if (!g) return
  const group = panel.group
  const own = members(group, g.id)
  setMeta(panel, undefined)
  const last = own[own.length - 1]
  if (last && last !== panel) panel.api.moveTo({ group, index: group.panels.indexOf(last) })
}

/** Свернуть или развернуть; при сворачивании активная вкладка группы уступает место соседней вне группы (если есть). */
export function toggleTabGroup(panel: IDockviewPanel, collapsed = !tabGroupOf(panel)?.collapsed): void {
  const g = tabGroupOf(panel)
  if (!g) return
  const group = panel.group
  updateTabGroup(group, g.id, { collapsed })
  if (collapsed && group.activePanel && tabGroupOf(group.activePanel)?.id === g.id) {
    group.panels.find((p) => tabGroupOf(p)?.id !== g.id)?.api.setActive()
  }
}

export async function renameTabGroup(panel: IDockviewPanel): Promise<void> {
  const g = tabGroupOf(panel)
  if (!g) return
  const name = await askText(t('Переименовать группу'), t('Название группы (можно оставить пустым)'), g.name)
  if (name !== null) updateTabGroup(panel.group, g.id, { name: name.trim().slice(0, 60) })
}

export function pickTabGroupColor(panel: IDockviewPanel): void {
  const g = tabGroupOf(panel)
  if (!g) return
  useQuickInput.getState().showPick({
    placeholder: t('Цвет группы «{name}»', { name: tabGroupLabel(g) }),
    activeId: String(g.color),
    items: TAB_GROUP_COLORS.map((c) => ({ id: String(c.n), label: c.label, icon: 'circle-filled', run: () => updateTabGroup(panel.group, g.id, { color: c.n }) })),
  })
}

export function ungroupTabs(panel: IDockviewPanel): void {
  const g = tabGroupOf(panel)
  if (g) for (const p of members(panel.group, g.id)) setMeta(p, undefined)
}

export async function closeTabGroup(panel: IDockviewPanel): Promise<void> {
  const g = tabGroupOf(panel)
  if (g) for (const p of members(panel.group, g.id)) if (!(await closeEditor(p))) return
}

/** Пункты контекстного меню вкладки (прикреплённые в группы не входят — как в Chrome). */
export function tabGroupMenu(panel: IDockviewPanel): { label: string; action: () => void }[] {
  if (isPinned(panel)) return []
  const own = tabGroupOf(panel)
  const items: { label: string; action: () => void }[] = [{ label: t('Добавить в новую группу'), action: () => void newTabGroup(panel) }]
  for (const g of tabGroupsIn(panel.group)) {
    if (g.id !== own?.id) items.push({ label: t('Добавить в группу «{name}»', { name: tabGroupLabel(g) }), action: () => addToTabGroup(panel, g) })
  }
  if (!own) return items
  return [
    ...items,
    { label: t('Убрать из группы'), action: () => removeFromTabGroup(panel) },
    { label: own.collapsed ? t('Развернуть группу вкладок') : t('Свернуть группу вкладок'), action: () => toggleTabGroup(panel) },
    { label: t('Переименовать группу…'), action: () => void renameTabGroup(panel) },
    { label: t('Цвет группы…'), action: () => pickTabGroupColor(panel) },
    { label: t('Разгруппировать'), action: () => ungroupTabs(panel) },
    { label: t('Закрыть группу вкладок'), action: () => void closeTabGroup(panel) },
  ]
}

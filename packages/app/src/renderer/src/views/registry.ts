import type { FunctionComponent } from 'react'
import { moduleOn, type ModuleId } from '../modules/registry'

/** Контейнер боковой панели (значок на панели действий). */
export interface ViewContainer {
  id: string
  title: string
  icon: string
  order: number
  component: FunctionComponent
  /** команда, которую показывает подсказка значка */
  command?: string
  /** число на значке (хук: вызывается при отрисовке панели действий) */
  useBadge?: () => number | undefined
  /** раздел модуля: выключен модуль — нет и значка */
  module?: ModuleId
}

const containers = new Map<string, ViewContainer>()
/** Прежние id панелей → нынешние (сохранённые раскладки, команды): «История» вошла в «Чаты». */
export const CONTAINER_ALIASES: Record<string, string> = { history: 'chats' }

export function registerViewContainer(c: ViewContainer): void {
  containers.set(c.id, c)
}

/** Разделы с значками на панели действий — только включённых модулей. */
export function viewContainers(): ViewContainer[] {
  return [...containers.values()].filter((c) => !c.module || moduleOn(c.module)).sort((a, b) => a.order - b.order)
}

/** Раздел по id (с псевдонимами); раздел выключенного модуля — как будто его нет. */
export function getViewContainer(id: string): ViewContainer | undefined {
  const c = containers.get(CONTAINER_ALIASES[id] ?? id)
  return c && (!c.module || moduleOn(c.module)) ? c : undefined
}

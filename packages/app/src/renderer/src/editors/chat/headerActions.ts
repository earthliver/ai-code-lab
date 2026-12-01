import type { FunctionComponent } from 'react'
import type { DockviewPanelApi } from 'dockview-react'
import { moduleOn, type ModuleId } from '../../modules/registry'
import type { ChatParams } from './ChatEditor'

export interface ChatHeaderActionProps {
  params: ChatParams
  api: DockviewPanelApi
  /** записать в параметры вкладки (поверх актуальных, а не тех, что были при отрисовке) */
  setParams: (patch: Partial<ChatParams>) => void
}

/** Кнопка шапки чата, которую приносит модуль (например, «Jira» у «Агентов»). */
export interface ChatHeaderActionDef {
  id: string
  order: number
  module?: ModuleId
  Component: FunctionComponent<ChatHeaderActionProps>
}

const actions: ChatHeaderActionDef[] = []

export function registerChatHeaderAction(def: ChatHeaderActionDef): void {
  const i = actions.findIndex((d) => d.id === def.id)
  if (i >= 0) actions[i] = def
  else actions.push(def)
}

export function chatHeaderActions(): ChatHeaderActionDef[] {
  return actions.filter((d) => !d.module || moduleOn(d.module)).sort((a, b) => a.order - b.order)
}

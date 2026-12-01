import type { FunctionComponent } from 'react'
import { moduleOn, type ModuleId } from '../modules/registry'

/** Раздел вкладки «Аккаунты», который приносит модуль (например, «Источники данных для агентов»). */
export interface AccountsSectionDef {
  id: string
  title: () => string
  /** порядок среди разделов модулей (они встают перед «Git-серверами») */
  order: number
  module?: ModuleId
  Component: FunctionComponent
}

const sections: AccountsSectionDef[] = []

export function registerAccountsSection(def: AccountsSectionDef): void {
  const i = sections.findIndex((d) => d.id === def.id)
  if (i >= 0) sections[i] = def
  else sections.push(def)
}

/** Разделы включённых модулей по порядку. */
export function accountsSections(): AccountsSectionDef[] {
  return sections.filter((d) => !d.module || moduleOn(d.module)).sort((a, b) => a.order - b.order)
}

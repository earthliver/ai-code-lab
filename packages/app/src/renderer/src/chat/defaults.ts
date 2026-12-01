import type { AppSettings } from '@efpat/shared'
import { t } from '@efpat/shared/i18n'
import { useApp } from '../state/app'
import { notify } from '../state/notify'

type ChatSettings = AppSettings['chat']
export type ChatDefaults = Pick<ChatSettings, 'model' | 'effort' | 'mode'>

/** Умолчания текущей рабочей области (null — не заданы или сброшены). */
export function workspaceDefaults(): Partial<ChatDefaults> | null {
  const st = useApp.getState()
  const w = st.workspace ? st.settings?.chat.byWorkspace?.[st.workspace.id] : undefined
  return w?.on ? w : null
}

/** Умолчания нового чата: рабочей области (если заданы), иначе общие из настроек «Чат». */
export function chatDefaults(): ChatDefaults {
  const s = useApp.getState().settings?.chat
  const w = workspaceDefaults()
  return { model: w?.model ?? s?.model ?? 'opus', effort: w?.effort ?? s?.effort ?? 'high', mode: w?.mode ?? s?.mode ?? 'default' }
}

/** Модель, усилие и режим чата — умолчаниями рабочей области (пустое значение — прежнее или общее). */
export async function saveWorkspaceDefaults(d: { model?: string; effort?: ChatDefaults['effort']; mode?: string }): Promise<void> {
  const st = useApp.getState()
  if (!st.workspace) return void notify('warning', t('Рабочая область не открыта'))
  const mode = d.mode === 'default' || d.mode === 'acceptEdits' || d.mode === 'plan' || d.mode === 'auto' ? d.mode : undefined
  await st.updateSettings({ chat: { byWorkspace: { [st.workspace.id]: { on: true, ...(d.model ? { model: d.model } : {}), ...(d.effort ? { effort: d.effort } : {}), ...(mode ? { mode } : {}) } } } })
  notify('info', t('Новые чаты в рабочей области «{name}» откроются с этими моделью, усилием и режимом', { name: st.workspace.name }))
}

/** Сбросить умолчания рабочей области: настройки сливаются, ключ не удалить — выключаем. */
export async function clearWorkspaceDefaults(): Promise<void> {
  const st = useApp.getState()
  if (!st.workspace) return
  await st.updateSettings({ chat: { byWorkspace: { [st.workspace.id]: { on: false } } } })
}

// Чем чат выполняет блок кода из ответа (кнопка ▶, markdown/codeRun.ts): консоли с машины (движок, `agent.shells`,
// спрашивается один раз), выбор по языку из «Настроек» (`chat.runShell`), запуск — тот же `agent.bash`, что у «!».
import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import { engineCall } from '../engine/client'
import { useApp } from '../state/app'
import { notify } from '../state/notify'
import { defaultShell, type CodeRunner, type ShellOption } from '../markdown/codeRun'

const useShellList = create<{ list: ShellOption[] | null; loading: boolean }>(() => ({ list: null, loading: false }))

function loadShells(): void {
  if (useShellList.getState().list || useShellList.getState().loading) return
  useShellList.setState({ loading: true })
  void engineCall<ShellOption[]>('agent.shells')
    .then((list) => useShellList.setState({ list }))
    .catch(() => useShellList.setState({ list: [] }))
    .finally(() => useShellList.setState({ loading: false }))
}

/** null — блоки кода в этом чате не выполняются (не агент Claude, режим планирования, консолей нет). */
export function useCodeRunner(chatId: string, enabled: boolean): CodeRunner | null {
  useEffect(() => {
    if (enabled) loadShells()
  }, [enabled])
  const list = useShellList((s) => s.list)
  const saved = useApp((s) => s.settings?.chat.runShell)
  const update = useApp((s) => s.updateSettings)
  return useMemo(() => {
    if (!enabled || !list?.length) return null
    const ids = list.map((s) => s.id)
    return {
      shells: list,
      run: (command, shell) => engineCall('agent.bash', { chatId, command, shell }).catch((e: Error) => notify('error', e.message)),
      shellFor: (family) => defaultShell(family, ids, saved?.[family]),
      remember: (family, shell) => void update({ chat: { runShell: { [family]: shell } } }),
    }
  }, [chatId, enabled, list, saved, update])
}

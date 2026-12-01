import { useEffect, useState } from 'react'
import type { IDockviewPanel } from 'dockview-react'
import { getDockApi } from '../editors/registry'

export interface DockPanelsState {
  panels: IDockviewPanel[]
  active?: string
}

/**
 * Вкладки области редакторов для боковых панелей. Обновляется при открытии, закрытии,
 * смене активной, загрузке раскладки, переименовании вкладки (чат получает заголовок
 * из первого запроса уже после открытия) и смене её параметров.
 */
export function useDockPanels(filter?: (p: IDockviewPanel) => boolean): DockPanelsState {
  const [state, setState] = useState<DockPanelsState>({ panels: [] })
  useEffect(() => {
    let disposed = false
    let timer: number | undefined
    let subs: { dispose(): void }[] = []
    let titleSubs: { dispose(): void }[] = []
    const attach = () => {
      if (disposed) return
      const api = getDockApi()
      if (!api) {
        timer = window.setTimeout(attach, 200)
        return
      }
      const update = () => {
        titleSubs.forEach((s) => s.dispose())
        // параметры — например, к транскрипту подключили чат: он становится «открытым чатом»
        titleSubs = api.panels.flatMap((p) => [p.api.onDidTitleChange(update), p.api.onDidParametersChange(update)])
        setState({ panels: api.panels.filter((p) => !filter || filter(p)), active: api.activePanel?.id })
      }
      update()
      subs = [api.onDidAddPanel(update), api.onDidRemovePanel(update), api.onDidActivePanelChange(update), api.onDidLayoutFromJSON(update)]
    }
    attach()
    return () => {
      disposed = true
      window.clearTimeout(timer)
      subs.forEach((s) => s.dispose())
      titleSubs.forEach((s) => s.dispose())
    }
  }, [])
  return state
}

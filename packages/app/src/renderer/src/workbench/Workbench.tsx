import { useEffect, useRef, useState } from 'react'
import type { DockviewApi, SerializedDockview } from 'dockview-react'
import { t } from '@efpat/shared/i18n'
import { invoke, onEvent } from '../ipc'
import { useApp } from '../state/app'
import { useLayout, type ShellLayout } from '../state/layout'
import { useStatus } from '../state/status'
import { useActiveEditor } from '../state/activeEditor'
import { notify } from '../state/notify'
import { EditorArea } from '../editors/EditorArea'
import { getDockApi, getEditorType, openEditor, setAskSave, type PanelMeta } from '../editors/registry'
import { registerDefaultCommands, registerDefaultQuickProviders } from '../commands/defaults'
import { registerFileCommands, registerFileQuickProvider, syncEditorStatus } from '../commands/files'
import { ContextMenuHost } from './ContextMenu'
import { registerChatCommands, syncLimits } from '../chat/commands'
import { registerTerminalCommands } from '../terminal/commands'
import { registerRemoteCommands } from '../remote/remoteControl'
import { registerQuickButtonsCommand } from '../chat/QuickButtonsEditor'
import { registerHistoryCommands } from '../history/commands'
import { registerAgentCommands, syncAgentStatus } from '../agent/commands'
import { installAgentCommitHint, registerGitCommands, syncGitStatus } from '../git/commands'
import { installCiStatus } from '../forge/ciStatus'
import { registerAccountCommands } from '../accounts/chat'
import { useAccounts } from '../accounts/store'
import { useSkills } from '../skills/store'
import { useGit } from '../git/store'
import { useAgent } from '../agent/store'
import { historyCall } from '../history/client'
import { engineCall } from '../engine/client'
import { getChat } from '../chat/store'
import { watchAttention } from '../chat/attention'
import { formatKey, installKeybindings } from '../commands/keybindings'
import { TitleBar } from './TitleBar'
import { BottomPanel, Sash, SecondarySideBar, SideBar, StatusBar } from './Parts'
import { QuickInput } from './QuickInput'
import { confirm, DialogHost, Toasts } from './Dialogs'
import { installTooltips } from './tooltips'
import { installDebug } from './debug'
import { executeCommand, getCommand } from '../commands/registry'
import { pinLayoutScroll } from './scroll'
import { announceUpdate } from '../help/whatsNew'
import '../modules'
import { activeModules, startModules } from '../modules/registry'
import { startVpn } from '../vpn/vpn'

interface SavedLayout {
  v: 1
  shell: ShellLayout
  dock: SerializedDockview | null
}

let booted = false

/** Заголовки вкладок — заново из параметров: раскладку могли сохранить на другом языке интерфейса. */
function retitlePanels(dock: DockviewApi): void {
  for (const p of dock.panels) {
    const meta = p.params as PanelMeta | undefined
    const title = meta?.__type ? getEditorType(meta.__type)?.title(p.params) : undefined
    if (title && title !== p.title) p.api.setTitle(title)
  }
}

/** Один раз за жизнь окна: команды, палитра, клавиши, диалог сохранения, элементы строки состояния. */
function boot(): void {
  if (booted) return
  booted = true
  registerDefaultCommands()
  registerDefaultQuickProviders()
  registerFileCommands()
  registerFileQuickProvider()
  syncEditorStatus()
  registerChatCommands()
  registerHistoryCommands()
  syncLimits()
  registerAgentCommands()
  syncAgentStatus()
  registerGitCommands()
  syncGitStatus()
  installCiStatus()
  installAgentCommitHint()
  registerAccountCommands()
  registerTerminalCommands()
  registerRemoteCommands()
  registerQuickButtonsCommand()
  // модули: включённые — сразу (как придут настройки), дальше — по галочкам в Настройках → «Модули»
  startModules()
  // «Работать только при подключённом VPN»: значок и сообщения (сами запросы закрывают движок и «Агенты»)
  startVpn()
  void useAccounts.getState().load()
  installKeybindings({
    dev: false,
    userBindings: () => useApp.getState().settings?.keybindings ?? [],
    onChordPending: (k) => useStatus.getState().setChord(k),
  })
  setAskSave(async (title) => {
    const r = await confirm(
      t('Несохранённые изменения'),
      t('Сохранить изменения в «{title}»?', { title }),
      [
        { id: 'save', label: t('Сохранить'), primary: true },
        { id: 'discard', label: t('Не сохранять') },
        { id: 'cancel', label: t('Отмена') },
      ],
      'cancel',
      t('Если не сохранить, изменения будут потеряны.'),
    )
    return r as 'save' | 'discard' | 'cancel'
  })
  const status = useStatus.getState()
  status.setItem({
    id: 'app.brand',
    alignment: 'left',
    priority: 1000,
    text: 'AI Code Lab',
    icon: 'beaker',
    tooltip: t('Палитра команд ({key})', { key: formatKey('mod+shift+p') }),
    command: 'workbench.showCommands',
    kind: 'accent',
  })
  status.setItem({
    id: 'app.notifications',
    alignment: 'right',
    priority: 1000,
    text: '',
    icon: 'bell',
    tooltip: t('Уведомления'),
    command: 'workbench.togglePanel',
  })
  // отладочный доступ для сценариев проверки через CDP (tools/cdp.mjs)
  installDebug({ dock: () => getDockApi(), open: openEditor, engineCall, historyCall, agent: useAgent, skills: useSkills, git: useGit, layout: useLayout, accounts: useAccounts, chat: getChat, modules: activeModules, command: (id: string) => !!getCommand(id), run: (id: string, args?: unknown) => executeCommand(id, args) })
  // чат ждёт, а окно в фоне — мигание на панели задач
  watchAttention()
  // подсказки приложения вместо системных: быстрее и в цветах темы
  installTooltips()
  // меню приложения macOS: только свои пункты («О программе», «Настройки»)
  onEvent('menu.command', ({ command }) => {
    if (command === 'app.about' || command === 'workbench.openSettings') void executeCommand(command)
  })
  // раскладка окна не прокручивается (scrollIntoView и focus() сдвигали её)
  pinLayoutScroll()
  window.addEventListener('unhandledrejection', (e) => {
    const msg = (e.reason as Error)?.message ?? String(e.reason)
    notify('error', msg)
  })
}

export function Workbench() {
  const ready = useApp((s) => s.ready)
  const workspaceId = useApp((s) => s.workspace?.id ?? 'empty')
  const layout = useLayout()
  const [dock, setDock] = useState<DockviewApi | null>(null)
  const loading = useRef(false)
  const currentWs = useRef<string | null>(null)

  useEffect(() => {
    boot()
    useApp
      .getState()
      .init()
      .catch((e: Error) => notify('error', t('Не удалось запустить: {error}', { error: e.message })))
  }, [])

  // при смене рабочей области — её раскладка и вкладки
  useEffect(() => {
    if (!ready || !dock) return
    let cancelled = false
    loading.current = true
    void invoke('layout.load', { workspaceId })
      .then((raw) => {
        if (cancelled) return
        const saved = raw as SavedLayout | null
        useLayout.getState().load(saved?.shell)
        try {
          if (saved?.dock) {
            dock.fromJSON(saved.dock)
            retitlePanels(dock)
          } else dock.clear()
        } catch (err) {
          console.warn('раскладка не восстановилась', err)
          dock.clear()
        }
        if (dock.panels.length === 0) openEditor('welcome', {})
      })
      .finally(() => {
        if (cancelled) return
        currentWs.current = workspaceId
        loading.current = false
      })
    return () => {
      cancelled = true
    }
  }, [ready, dock, workspaceId])

  // после обновления — уведомление со ссылкой на «Что нового»
  const appVersion = useApp((s) => s.info?.versions.app)
  useEffect(() => {
    if (ready) announceUpdate(appVersion)
  }, [ready, appVersion])

  // сохранение раскладки (с задержкой — перетаскивание шлёт много событий)
  useEffect(() => {
    if (!dock) return
    let timer: number | undefined
    const save = () => {
      if (loading.current || !currentWs.current) return
      window.clearTimeout(timer)
      const ws = currentWs.current
      timer = window.setTimeout(() => {
        const data: SavedLayout = { v: 1, shell: useLayout.getState().snapshot(), dock: dock.toJSON() }
        void invoke('layout.save', { workspaceId: ws, data })
      }, 300)
    }
    const d = dock.onDidLayoutChange(save)
    const unsub = useLayout.subscribe(save)
    // строка состояния редактора — только пока активна его вкладка
    const a = dock.onDidActivePanelChange((e) => {
      const info = useActiveEditor.getState().info
      if (info && e.panel?.id !== info.panelId) useActiveEditor.getState().set(null)
    })
    return () => {
      a.dispose()
      d.dispose()
      unsub()
      window.clearTimeout(timer)
    }
  }, [dock])

  const maxSide = Math.max(240, Math.round(window.innerWidth * 0.6))
  return (
    <div className="workbench">
      <TitleBar />
      <div className="wb-body">
        {/* панель действий — строкой в верху боковой панели (Parts.tsx, SideBar) */}
        {layout.sidebarVisible && (
          <>
            <div className="wb-sidebar" style={{ width: layout.sidebarWidth }}>
              <SideBar />
            </div>
            <Sash axis="x" value={layout.sidebarWidth} min={170} max={maxSide} onChange={(w) => layout.set({ sidebarWidth: w })} />
          </>
        )}
        <div className="wb-center">
          <div className="wb-editors">
            <EditorArea onReady={setDock} />
          </div>
          {layout.panelVisible && (
            <>
              <Sash axis="y" invert value={layout.panelHeight} min={80} max={Math.round(window.innerHeight * 0.8)} onChange={(h) => layout.set({ panelHeight: h })} />
              <div className="wb-panel" style={{ height: layout.panelHeight }}>
                <BottomPanel />
              </div>
            </>
          )}
        </div>
        {layout.secondaryVisible && (
          <>
            <Sash axis="x" invert value={layout.secondaryWidth} min={200} max={maxSide} onChange={(w) => layout.set({ secondaryWidth: w })} />
            <div className="wb-secondary" style={{ width: layout.secondaryWidth }}>
              <SecondarySideBar />
            </div>
          </>
        )}
      </div>
      <StatusBar />
      <QuickInput />
      <DialogHost />
      <ContextMenuHost />
      <Toasts />
    </div>
  )
}

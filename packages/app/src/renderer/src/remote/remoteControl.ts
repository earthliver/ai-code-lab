// Remote Control (просьба пользователя 16.11.2026): продолжать работу с телефона или из claude.ai/code. Agent SDK его не
// умеет, поэтому Claude Code запускается сам во вкладке терминала (claude.exe приложения; нужен
// вход по подписке). Два режима: сервер в папке (`claude remote-control`) и этот чат (`claude --resume <id>
// --remote-control`). Во втором процесс чата в приложении засыпает (`agent.release`), и пока терминал жив, писать в чат
// здесь нельзя: два Claude Code в одной сессии перепишут друг другу журнал.
import { create } from 'zustand'
import { MAIN_CLAUDE_ID } from '@efpat/shared/accounts'
import type { ProviderKind } from '@efpat/shared/agent'
import { t } from '@efpat/shared/i18n'
import { getDockApi, getEditorType, openEditor, type PanelMeta } from '../editors/registry'
import type { TerminalParams } from '../editors/terminal/TerminalEditor'
import type { ChatParams } from '../editors/chat/ChatEditor'
import { engineCall } from '../engine/client'
import { getChat } from '../chat/store'
import { basename } from '../files/paths'
import { invoke } from '../ipc'
import { useApp } from '../state/app'
import { notify } from '../state/notify'
import { confirm } from '../workbench/Dialogs'
import { useQuickInput } from '../workbench/quickStore'
import { registerCommands } from '../commands/registry'
import { termCall } from '../terminal/client'
import { chatArgs, chatTermId, serverArgs, serverTermId, SESSION_ID } from './args'

/** Сессии, отданные Remote Control: id сессии Claude Code → id терминала. Ставит и снимает вкладка терминала. */
export const useRemote = create<{ chats: Record<string, string> }>(() => ({ chats: {} }))

export function lockChat(nativeId: string, termId: string): void {
  useRemote.setState((s) => (s.chats[nativeId] === termId ? s : { chats: { ...s.chats, [nativeId]: termId } }))
}

export function unlockChat(nativeId: string, termId: string): void {
  useRemote.setState((s) => {
    if (s.chats[nativeId] !== termId) return s
    const { [nativeId]: _gone, ...rest } = s.chats
    return { chats: rest }
  })
}

/** Набрали `/remote-control` или `/rc` в поле ввода — это наша команда, а не текст агенту. */
export const isRemoteCommand = (text: string) => /^\/(remote-control|rc)(\s|$)/i.test(text.trim())

/** Показать вкладку терминала Remote Control. */
export function focusTerminal(termId: string): void {
  const panel = getDockApi()?.panels.find((p) => (p.params as Partial<TerminalParams> | undefined)?.termId === termId)
  panel?.api.setActive()
}

/** Остановить Remote Control: завершить процесс терминала (вкладка остаётся с итогом). */
export function stopRemote(termId: string): void {
  void termCall('term.kill', { id: termId }).catch(() => undefined)
}

async function pickFolder(): Promise<string | null> {
  const folders = useApp.getState().workspace?.folders ?? []
  if (folders.length === 1) return folders[0]!
  if (!folders.length) return invoke('dialog.pickFolder', { title: t('Папка для Remote Control') })
  return new Promise((resolve) => {
    useQuickInput.getState().showPick({
      placeholder: t('В какой папке запустить Remote Control?'),
      items: [
        ...folders.map((f) => ({ id: f, label: basename(f) || f, description: f, icon: 'folder', run: () => resolve(f) })),
        {
          id: 'other',
          label: t('Другая папка…'),
          icon: 'folder-opened',
          run: () => void invoke('dialog.pickFolder', { title: t('Папка для Remote Control') }).then(resolve, () => resolve(null)),
        },
      ],
    })
  })
}

/**
 * Сервер Remote Control в папке: с телефона или claude.ai/code открываются сессии, которые работают здесь, в этой папке.
 * Вкладка одна на папку — повторный запуск её показывает.
 */
export async function startRemoteServer(folder?: string): Promise<void> {
  const dir = folder ?? (await pickFolder())
  if (!dir) return
  const name = basename(dir) || dir
  openEditor('terminal', {
    termId: serverTermId(dir),
    cwd: dir,
    title: t('Remote Control — {name}', { name }),
    claude: { args: serverArgs(name) },
  } satisfies TerminalParams)
}

export interface RemoteChatTarget {
  chatId: string
  cwd: string
  title?: string
  provider: ProviderKind
  accountId?: string
  nativeId?: string | null
}

/** Этот чат — с телефона: процесс чата засыпает, та же сессия открывается в Claude Code с Remote Control. */
export async function remoteChat(c: RemoteChatTarget): Promise<void> {
  if (c.provider !== 'claude-subscription' || (c.accountId && c.accountId !== MAIN_CLAUDE_ID))
    return void notify('info', t('Remote Control — только у агента Claude Code на основном входе'))
  const nativeId = getChat(c.chatId).info?.nativeId ?? c.nativeId ?? null
  if (!nativeId || !SESSION_ID.test(nativeId)) return void notify('info', t('Сессии ещё нет — отправьте первое сообщение, потом продолжайте с телефона'))
  const termId = chatTermId(nativeId)
  if (useRemote.getState().chats[nativeId]) return focusTerminal(termId)
  const title = c.title?.trim() || basename(c.cwd) || 'Code Lab'
  const ok = await confirm(
    t('Remote Control'),
    t('Продолжить этот чат с телефона или из claude.ai/code? Приложение остановит процесс чата и откроет ту же сессию в Claude Code с Remote Control во вкладке терминала.'),
    [
      { id: 'start', label: t('Запустить'), primary: true },
      { id: 'cancel', label: t('Отмена') },
    ],
    'cancel',
    t('Сессия появится в claude.ai/code и в приложении Claude на телефоне под именем «{title}». Пока Remote Control работает, писать в этот чат здесь нельзя. Чтобы вернуться — закройте вкладку терминала или нажмите «Остановить Remote Control».', { title }),
  )
  if (ok !== 'start') return
  try {
    await engineCall('agent.release', { chatId: c.chatId })
  } catch (e) {
    return void notify('warning', (e as Error).message)
  }
  lockChat(nativeId, termId)
  openEditor('terminal', {
    termId,
    cwd: c.cwd,
    title: t('Remote Control — {name}', { name: title }),
    claude: { args: chatArgs(nativeId, title), remoteOf: nativeId },
  } satisfies TerminalParams)
}

/** Чат активной вкладки (палитра команд). */
function activeChat(): RemoteChatTarget | null {
  const panel = getDockApi()?.activePanel
  const meta = panel?.params as PanelMeta | undefined
  if (!panel || !meta?.__type) return null
  const chatId = getEditorType(meta.__type)?.chatOf?.(panel.params as never)
  if (!chatId || meta.__type !== 'chat') return null
  const p = panel.params as ChatParams
  return { chatId, cwd: p.cwd, title: p.title, provider: p.provider, accountId: p.accountId, nativeId: p.nativeId }
}

export function registerRemoteCommands(): () => void {
  return registerCommands([
    { id: 'remote.server', title: t('Remote Control: сервер в папке…'), category: t('Claude'), icon: 'remote', run: () => void startRemoteServer() },
    {
      id: 'remote.chat',
      title: t('Remote Control: продолжить этот чат с телефона'),
      category: t('Claude'),
      icon: 'device-mobile',
      run: () => {
        const c = activeChat()
        if (!c) return notify('info', t('Откройте вкладку чата с агентом Claude Code'))
        void remoteChat(c)
      },
    },
  ])
}

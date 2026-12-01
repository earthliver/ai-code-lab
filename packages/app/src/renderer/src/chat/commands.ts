import type { LimitsSnapshot } from '@efpat/shared/agent'
import { t } from '@efpat/shared/i18n'
import { claudeChatTarget } from '../accounts/chat'
import { invoke } from '../ipc'
import { useApp } from '../state/app'
import { getDockApi, openEditor, type PanelMeta } from '../editors/registry'
import type { ChatParams } from '../editors/chat/ChatEditor'
import { registerCommands } from '../commands/registry'
import { engineCall, onLimits } from '../engine/client'
import { useAgent } from '../agent/store'
import { newChatInWorktree } from './worktree'
import { chatDefaults, clearWorkspaceDefaults, saveWorkspaceDefaults, workspaceDefaults } from './defaults'
import { getChat } from './store'
import { fsRoot } from '../files/paths'

function defaultCwd(): string {
  const st = useApp.getState()
  return st.workspace?.folders[0] ?? st.info?.paths.home ?? fsRoot()
}

/** Новый чат с агентом; `draft` — текст в поле ввода (не отправляется). false — агента в этой сборке нет. */
export function newChat(cwd = defaultCwd(), draft?: string): boolean {
  // умолчания рабочей области, иначе общие
  const d = chatDefaults()
  // основной вход Claude Code; в сборке для коллег — агент на ключе Claude API
  const target = claudeChatTarget()
  if (!target) return false
  const params: ChatParams = {
    chatId: crypto.randomUUID(),
    ...target,
    cwd,
    effort: d.effort,
    mode: d.mode,
    ...(draft ? { draft } : {}),
  }
  openEditor('chat', params)
  return true
}

export function activeChat(): ChatParams | undefined {
  const p = getDockApi()?.activePanel?.params as (PanelMeta & ChatParams) | undefined
  return p?.__type === 'chat' ? p : undefined
}

export function registerChatCommands(): () => void {
  return registerCommands([
    { id: 'chat.new', title: t('Новый чат'), category: t('Чат'), run: () => newChat() },
    {
      id: 'chat.newInFolder',
      title: t('Новый чат в папке…'),
      category: t('Чат'),
      run: async () => {
        const dir = await invoke('dialog.pickFolder', { title: t('Папка для агента') })
        if (dir) newChat(dir)
      },
    },
    { id: 'chat.newInWorktree', title: t('Новый чат в отдельной ветке (git worktree)…'), category: t('Чат'), run: () => void newChatInWorktree() },
    {
      id: 'chat.saveWorkspaceDefaults',
      title: t('Модель, усилие и режим этого чата — по умолчанию в рабочей области'),
      category: t('Чат'),
      when: () => !!activeChat() && !!useApp.getState().workspace,
      run: () => {
        const p = activeChat()!
        return saveWorkspaceDefaults({ model: p.model ?? getChat(p.chatId).info?.model, effort: p.effort, mode: p.mode })
      },
    },
    {
      id: 'chat.clearWorkspaceDefaults',
      title: t('Сбросить умолчания чатов рабочей области'),
      category: t('Чат'),
      when: () => !!workspaceDefaults(),
      run: () => clearWorkspaceDefaults(),
    },
    {
      id: 'chat.stop',
      title: t('Остановить ответ агента'),
      category: t('Чат'),
      when: () => !!activeChat(),
      run: () => engineCall('agent.interrupt', { chatId: activeChat()!.chatId }),
    },
    { id: 'limits.refresh', title: t('Обновить лимиты подписки'), category: t('Чат'), run: () => engineCall('limits.get', { force: true }) },
  ])
}

/** Лимиты основного входа — в общее состояние (панель «Агент», шаблон строки, вопрос перед отправкой). */
export function syncLimits(): void {
  onLimits((l: LimitsSnapshot) => useAgent.setState({ limits: l }))
}

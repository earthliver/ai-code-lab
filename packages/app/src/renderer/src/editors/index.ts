// Регистрация всех типов вкладок. Импортируется до монтирования области редакторов.
import { createElement } from 'react'
import { t } from '@efpat/shared/i18n'
import { ChatModelIcon, ModelIcon } from './ModelIcon'
import { getDockApi, registerEditorType } from './registry'
import { WelcomeEditor } from './types/Welcome'
import { AboutEditor } from './types/About'
import { SettingsEditor } from './types/Settings'
import { KeybindingsEditor } from './types/Keybindings'
import { QuickButtonsEditor } from '../chat/QuickButtonsEditor'
import { FileEditor, MarkdownPreviewEditor, type FileParams } from './file/FileEditor'
import { DiffEditor, diffKey, diffTitle, type DiffParams } from './file/DiffEditor'
import { fileIcon } from '../files/fileKinds'
import { ChatEditor, type ChatParams } from './chat/ChatEditor'
import { engineCall } from '../engine/client'
import { forgetChat } from '../chat/store'
import { askWorktreeCleanup } from '../chat/worktree'
import { basename, visibleName } from '../files/paths'
import { TerminalEditor, type TerminalParams } from './terminal/TerminalEditor'
import { termCall } from '../terminal/client'
import { TranscriptEditor } from './history/TranscriptEditor'
import { dropFrozen } from './history/TranscriptChat'
import { SearchEditor } from './history/SearchEditor'
import { SkillsEditor, type SkillsParams } from '../skills/SkillsEditor'
import { GitLogEditor, type GitLogParams } from '../git/GitLogEditor'
import { AccountsEditor } from '../accounts/AccountsEditor'
import type { SearchParams, TranscriptParams } from '../history/actions'
import { ForgeProjectEditor } from '../forge/ForgeProjectEditor'
import { ForgeMrEditor } from '../forge/ForgeMrEditor'
import type { ForgeFileParams, ForgeMrParams, ForgeProjectParams } from '../forge/actions'
import { ForgeFileEditor } from '../forge/ForgeFiles'
import { GuideEditor, WhatsNewEditor } from '../help/HelpDoc'


registerEditorType<TranscriptParams>({
  id: 'transcript',
  component: TranscriptEditor,
  resourceKey: (p) => `${p.key}|${p.agentId ?? ''}`,
  title: (p) => (p.title ? (p.title.length > 40 ? `${p.title.slice(0, 39)}…` : p.title) : t('Транскрипт')),
  icon: (p) => (p.agentId ? 'hubot' : 'book'),
  // модель сессии (круглый значок); с подключённым чатом — его модель
  tabIcon: (p) =>
    p.agentId ? undefined : p.chat ? createElement(ChatModelIcon, { chat: p.chat, shape: 'round' }) : p.model ? createElement(ModelIcon, { model: p.model, shape: 'round' }) : undefined,
  tooltip: (p) => p.title ?? p.key,
  chatOf: (p) => p.chat?.chatId,
  // ответы идут в подключённый чат и при скрытой вкладке — лента в хранилище чатов, вкладку можно размонтировать
  onClose: (p) => {
    if (!p.chat || p.chatOwned === false) return
    void engineCall('agent.close', { chatId: p.chat.chatId }).catch(() => undefined)
    forgetChat(p.chat.chatId)
    dropFrozen(p.chat.chatId)
  },
})

registerEditorType<SearchParams>({
  id: 'search',
  component: SearchEditor,
  // одна вкладка поиска: новый запрос открывается в ней
  resourceKey: () => 'search',
  title: (p) => (p.query ? t('Поиск: {query}', { query: p.query.length > 24 ? `${p.query.slice(0, 23)}…` : p.query }) : t('Поиск по истории')),
  icon: () => 'search',
})

registerEditorType<SkillsParams>({
  id: 'skills',
  component: SkillsEditor,
  // одна вкладка каталога: новый запрос открывается в ней
  resourceKey: () => 'skills',
  title: () => t('Скилы'),
  icon: () => 'library',
})

// внешние Git-серверы: проект (запросы, ветки, коммиты, пайплайны) и запрос на слияние; параметры маленькие —
// данные грузятся при открытии и в раскладку не пишутся
registerEditorType<ForgeProjectParams>({
  id: 'forge-project',
  component: ForgeProjectEditor,
  resourceKey: (p) => `${p.conn}|${p.project}`,
  title: (p) => p.project.split('/').pop() ?? p.project,
  icon: () => 'repo',
  tooltip: (p) => p.project,
})

// файл с сервера: одна вкладка на версию и путь, данные грузятся при открытии
registerEditorType<ForgeFileParams>({
  id: 'forge-file',
  component: ForgeFileEditor,
  resourceKey: (p) => `${p.conn}|${p.project}|${p.ref}|${p.path}`,
  title: (p) => p.path.split('/').pop() ?? p.path,
  icon: (p) => fileIcon(p.path).icon,
  iconColor: (p) => fileIcon(p.path).color,
  tooltip: (p) => `${p.project}: ${p.path} (${p.branch ?? p.ref.slice(0, 8)})`,
})

registerEditorType<ForgeMrParams>({
  id: 'forge-mr',
  component: ForgeMrEditor,
  resourceKey: (p) => `${p.conn}|${p.project}|${p.number}`,
  title: (p) => (p.title ? `${p.number} ${p.title}` : t('Запрос {n}', { n: p.number })),
  icon: () => 'git-pull-request',
  tooltip: (p) => `${p.project} · ${p.number}`,
})


registerEditorType<GitLogParams>({
  id: 'git-log',
  component: GitLogEditor,
  resourceKey: (p) => `${p.root.toLowerCase()}|${p.path ?? ''}`,
  title: (p) => t('История: {name}', { name: p.path ? (p.path.split('/').pop() ?? p.path) : basename(p.root) }),
  icon: () => 'git-commit',
  tooltip: (p) => (p.path ? `${p.root} → ${p.path}` : p.root),
})

registerEditorType<object>({
  id: 'welcome',
  component: WelcomeEditor,
  resourceKey: () => 'welcome',
  title: () => t('Добро пожаловать'),
  icon: () => 'home',
})

// справка: руководство со снимками экрана и «Что нового» по версиям (help/*.md)
registerEditorType<object>({
  id: 'guide',
  component: GuideEditor,
  resourceKey: () => 'guide',
  title: () => t('Руководство'),
  icon: () => 'book',
})

registerEditorType<object>({
  id: 'whats-new',
  component: WhatsNewEditor,
  resourceKey: () => 'whats-new',
  title: () => t('Что нового'),
  icon: () => 'sparkle',
})

registerEditorType<object>({
  id: 'about',
  component: AboutEditor,
  resourceKey: () => 'about',
  title: () => t('О программе'),
  icon: () => 'info',
})

registerEditorType<object>({
  id: 'settings',
  component: SettingsEditor,
  resourceKey: () => 'settings',
  title: () => t('Настройки'),
  icon: () => 'settings-gear',
})

registerEditorType<object>({
  id: 'accounts',
  component: AccountsEditor,
  resourceKey: () => 'accounts',
  title: () => t('Аккаунты'),
  icon: () => 'account',
})

registerEditorType<object>({
  id: 'quick-buttons',
  component: QuickButtonsEditor,
  resourceKey: () => 'quick-buttons',
  title: () => t('Кнопки поля ввода'),
  icon: () => 'settings-gear',
})


registerEditorType<object>({
  id: 'keybindings',
  component: KeybindingsEditor,
  resourceKey: () => 'keybindings',
  title: () => t('Горячие клавиши'),
  icon: () => 'keyboard',
})

registerEditorType<FileParams>({
  id: 'file',
  component: FileEditor,
  resourceKey: (p) => p.path.toLowerCase(),
  title: (p) => visibleName(basename(p.path)),
  icon: (p) => fileIcon(p.path).icon,
  iconColor: (p) => fileIcon(p.path).color,
  tooltip: (p) => visibleName(p.path),
})

registerEditorType<{ path: string }>({
  id: 'md-preview',
  component: MarkdownPreviewEditor,
  resourceKey: (p) => p.path.toLowerCase(),
  title: (p) => t('Просмотр: {name}', { name: basename(p.path) }),
  icon: () => 'open-preview',
  tooltip: (p) => p.path,
})

registerEditorType<DiffParams>({
  id: 'diff',
  component: DiffEditor,
  resourceKey: (p) => diffKey(p),
  title: (p) => diffTitle(p),
  icon: () => 'diff',
  tooltip: (p) => p.path,
})

registerEditorType<ChatParams>({
  id: 'chat',
  component: ChatEditor,
  resourceKey: (p) => p.chatId,
  title: (p) => p.title ?? t('Новый чат'),
  icon: () => 'comment-discussion',
  // значок — выбранная модель (Opus, Sonnet, GPT, Grok…), квадратный
  tabIcon: (p) => createElement(ChatModelIcon, { chat: p }),
  // поток событий и процесс не должны прерываться при перетаскивании вкладки
  renderer: 'always',
  tooltip: (p) => t('Чат с Claude · {cwd}', { cwd: p.cwd }),
  chatOf: (p) => p.chatId,
  onClose: (p) => {
    // этот же чат продолжают и в транскрипте — он забирает чат себе, процесс не останавливаем
    const heir = getDockApi()?.panels.find((x) => (x.params as Partial<TranscriptParams> | undefined)?.chat?.chatId === p.chatId)
    if (heir) {
      heir.api.updateParameters({ ...(heir.params as object), chatOwned: true })
      return
    }
    void engineCall('agent.close', { chatId: p.chatId }).catch(() => undefined)
    forgetChat(p.chatId)
    // снимок прошлой переписки (вкладки-превью из «Чатов» открываются и закрываются часто — не копить)
    dropFrozen(p.chatId)
    // чат в отдельной ветке — что делать с его рабочим деревом
    if (p.worktree) void askWorktreeCleanup(p.worktree)
  },
})

registerEditorType<TerminalParams>({
  id: 'terminal',
  component: TerminalEditor,
  resourceKey: (p) => p.termId,
  title: (p) => p.title ?? t('Терминал'),
  icon: () => 'terminal',
  // экран и прокрутка не должны пропадать при переключении вкладок
  renderer: 'always',
  tooltip: (p) => p.cwd ?? t('Терминал'),
  // закрыли вкладку — завершить оболочку со всем деревом процессов
  onClose: (p) => void termCall('term.kill', { id: p.termId }).catch(() => undefined),
})

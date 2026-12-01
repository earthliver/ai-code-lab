// Кнопки поля ввода чата: каталог значков, кнопки по умолчанию (Handoff и Compact — как было) и что уходит по нажатию.
// Чистые функции — тест quickButtons.test.ts; отрисовка — Composer, правка — вкладка QuickButtonsEditor.
import { t } from '@efpat/shared/i18n'
import type { QuickButton } from '@efpat/shared/quickButtons'

/** Свои значки: ладонь Handoff и пирог заполненности контекста (у Compact). */
export const CUSTOM_ICONS = ['hand', 'pie'] as const

/** 98 значков codicon с разными рисунками (у codicon бывают синонимы одного рисунка — их здесь нет) + 2 своих = 100. */
export const CODICON_ICONS = [
  'sparkle', 'rocket', 'zap', 'lightbulb', 'lightbulb-sparkle', 'flame', 'star-full', 'heart', 'pass', 'check',
  'checklist', 'list-ordered', 'comment', 'comment-discussion', 'note', 'book', 'bookmark', 'edit', 'wand', 'beaker',
  'bug', 'debug-alt', 'tools', 'settings-gear', 'terminal', 'code', 'file', 'files', 'new-file', 'folder',
  'folder-opened', 'archive', 'package', 'save', 'cloud', 'cloud-upload', 'cloud-download', 'database', 'server', 'globe',
  'link', 'search', 'filter', 'history', 'calendar', 'bell', 'megaphone', 'mail', 'send', 'inbox',
  'graph', 'pie-chart', 'pulse', 'dashboard', 'table', 'preview', 'eye', 'diff', 'git-branch', 'git-commit',
  'git-merge', 'git-pull-request', 'repo', 'shield', 'lock', 'unlock', 'key', 'verified', 'person', 'account',
  'organization', 'feedback', 'smiley', 'robot', 'target', 'milestone', 'flag', 'tag', 'broadcast', 'play',
  'run-all', 'sync', 'refresh', 'discard', 'trash', 'export', 'question', 'info', 'warning', 'compass',
  'map', 'home', 'device-mobile', 'remote', 'gift', 'coffee', 'music', 'telescope',
] as const

export const QUICK_ICONS: readonly string[] = [...CUSTOM_ICONS, ...CODICON_ICONS]

/** Команды, которые Agent SDK выполняет, даже если их нет в присланном списке. */
const ALWAYS_AVAILABLE = new Set(['compact'])

/** Кнопки по умолчанию — как было до настройки: Handoff и Compact, обе через окно. */
export function defaultButtons(): QuickButton[] {
  return [
    {
      id: 'handoff',
      label: 'Handoff',
      icon: 'hand',
      action: 'command',
      command: 'handoff',
      mode: 'ask',
      askTitle: t('Handoff — сводка для следующей сессии'),
      askMessage: t('Что учесть в сводке? Пустое поле — сводка как обычно.'),
    },
    {
      id: 'compact',
      label: 'Compact',
      icon: 'pie',
      action: 'command',
      command: 'compact',
      mode: 'ask',
      askTitle: t('Compact — сжать историю'),
      askMessage: t('Что сохранить при сжатии? Пустое поле — сжать как обычно.'),
    },
  ]
}

/** Кнопки из настроек; null — по умолчанию. */
export function effectiveButtons(items: QuickButton[] | null | undefined): QuickButton[] {
  return items ?? defaultButtons()
}

/**
 * Видна ли кнопка в этом чате: скил или команда — только у агента Claude Code и только если он её знает (пока список
 * не пришёл — считаем, что знает); текст запроса и действие приложения — в любом чате с полем ввода.
 */
export function buttonVisible(b: QuickButton, agent: boolean, commands: readonly string[]): boolean {
  if (b.action !== 'command') return true
  if (!agent || !b.command) return false
  return !commands.length || ALWAYS_AVAILABLE.has(b.command) || commands.includes(b.command)
}

/** Текст команды: `/имя`, постоянное дополнение и то, что ввели в окне. */
export function commandText(b: QuickButton, extra = ''): string {
  const tail = [b.text?.trim(), extra.trim()].filter(Boolean).join(' ')
  return tail ? `/${b.command} ${tail}` : `/${b.command}`
}

/** Новый id кнопки, не совпадающий с имеющимися. */
export function newButtonId(taken: readonly QuickButton[]): string {
  const ids = new Set(taken.map((b) => b.id))
  for (let n = 1; ; n++) if (!ids.has(`b${n}`)) return `b${n}`
}

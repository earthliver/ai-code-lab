import type { ToolKind } from '@efpat/shared/agent'
import { t, tp } from '@efpat/shared/i18n'
import { pathSep } from '../files/paths'
import { isWin } from '../platform'

export const TOOL_ICON: Record<ToolKind, string> = {
  shell: 'terminal',
  edit: 'edit',
  write: 'new-file',
  read: 'file',
  search: 'search',
  web: 'globe',
  mcp: 'plug',
  agent: 'hubot',
  todo: 'checklist',
  question: 'question',
  plan: 'list-ordered',
  other: 'tools',
}

type Input = Record<string, any>

function asInput(input: unknown): Input {
  if (input && typeof input === 'object') return input as Input
  if (typeof input === 'string' && input.trim().startsWith('{')) {
    try {
      return JSON.parse(input) as Input
    } catch {
      return {}
    }
  }
  return {}
}

export function inputOf(input: unknown): Input {
  return asInput(input)
}

function shortPath(p: string): string {
  const sep = pathSep()
  // в Windows путь бывает с любыми косыми; в POSIX «\\» — часть имени
  const parts = isWin() ? p.split(/[\\/]/) : p.split('/')
  return parts.length > 3 ? `…${sep}${parts.slice(-3).join(sep)}` : p
}

/** Короткая подпись вызова: «$ npm test», «main.ts», «"pattern" в src»… */
export function toolSummary(name: string, input: unknown): string {
  const i = asInput(input)
  switch (name) {
    case 'Bash':
    case 'PowerShell':
      return i.description ? `${i.description}` : String(i.command ?? '').split('\n')[0] ?? ''
    case 'Read':
      return i.file_path ? shortPath(String(i.file_path)) + (i.offset ? ` ${t('(с {offset})', { offset: i.offset })}` : '') : ''
    case 'Edit':
    case 'MultiEdit':
    case 'Write':
    case 'NotebookEdit':
    case 'ApplyPatch':
      return i.file_path || i.notebook_path ? shortPath(String(i.file_path ?? i.notebook_path)) : ''
    case 'Glob':
      return String(i.pattern ?? '') + (i.path ? ` ${t('в {path}', { path: shortPath(String(i.path)) })}` : '')
    case 'Grep':
      return t('«{pattern}»', { pattern: String(i.pattern ?? '') }) + (i.path ? ` ${t('в {path}', { path: shortPath(String(i.path)) })}` : '') + (i.glob ? ` (${i.glob})` : '')
    case 'WebFetch':
      return String(i.url ?? '')
    case 'WebSearch':
      return String(i.query ?? '')
    case 'Agent':
    case 'Task':
      return String(i.description ?? i.subagent_type ?? '')
    case 'TodoWrite':
      return Array.isArray(i.todos) ? tp(i.todos.length, '{n} задача|{n} задачи|{n} задач') : ''
    case 'Skill':
      return String(i.skill ?? i.command ?? '')
    default:
      if (name.startsWith('mcp__')) {
        const [, server, tool] = name.split('__')
        return `${server} · ${tool}`
      }
      return ''
  }
}

export function toolTitle(name: string): string {
  const map: Record<string, string> = {
    Bash: t('Команда'),
    PowerShell: 'PowerShell',
    Read: t('Чтение'),
    Edit: t('Правка'),
    MultiEdit: t('Правки'),
    Write: t('Запись файла'),
    Glob: t('Поиск файлов'),
    Grep: t('Поиск по тексту'),
    WebFetch: t('Загрузка страницы'),
    WebSearch: t('Поиск в интернете'),
    Agent: t('Субагент'),
    Task: t('Субагент'),
    TodoWrite: t('Задачи'),
    Skill: t('Скил'),
    NotebookEdit: t('Правка блокнота'),
    ToolSearch: t('Поиск инструментов'),
    // Codex: правка файла (apply_patch) и запрос дополнительных прав
    ApplyPatch: t('Правка файла'),
    Permissions: t('Права'),
  }
  if (map[name]) return map[name]!
  if (name.startsWith('mcp__')) return 'MCP'
  return name
}

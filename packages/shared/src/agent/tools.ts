import type { ToolKind } from './events'

/** Вид инструмента Claude Code — для иконки, карточки и фильтров поиска. */
export function toolKindOf(name: string): ToolKind {
  if (name.startsWith('mcp__')) return 'mcp'
  switch (name) {
    case 'Bash':
    case 'PowerShell':
    case 'BashOutput':
    case 'KillShell':
      return 'shell'
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit':
    case 'ApplyPatch':
      return 'edit'
    case 'Write':
      return 'write'
    case 'Read':
      return 'read'
    case 'Glob':
    case 'Grep':
    case 'LS':
    case 'ToolSearch':
      return 'search'
    case 'WebFetch':
    case 'WebSearch':
      return 'web'
    case 'Agent':
    case 'Task':
      return 'agent'
    case 'TodoWrite':
    case 'TaskCreate':
    case 'TaskUpdate':
    case 'TaskList':
    case 'TaskGet':
      return 'todo'
    case 'AskUserQuestion':
      return 'question'
    case 'ExitPlanMode':
    case 'EnterPlanMode':
      return 'plan'
    default:
      return 'other'
  }
}

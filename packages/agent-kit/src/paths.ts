import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { isBlockedPath, isInsideDir } from '@efpat/shared/dangerousPath'

/** Папки Claude Code. Корень передаётся снаружи: в тестах — временная папка, не ~\.claude. */
export interface ClaudeDirs {
  root: string
  projects: string
  plans: string
  tasks: string
  sessions: string
  skills: string
  settings: string
  localSettings: string
}

export function claudeDirs(root: string): ClaudeDirs {
  return {
    root,
    projects: join(root, 'projects'),
    plans: join(root, 'plans'),
    tasks: join(root, 'tasks'),
    sessions: join(root, 'sessions'),
    skills: join(root, 'skills'),
    settings: join(root, 'settings.json'),
    localSettings: join(root, 'settings.local.json'),
  }
}

/** Папки планов: ~/.claude/plans и папка планов того каталога Claude, журналы которого читаем (CLAUDE_CONFIG_DIR и т. п.). */
export function planDirsFor(dirs: ClaudeDirs): string[] {
  const home = join(homedir(), '.claude', 'plans')
  return dirs.plans.toLowerCase() === home.toLowerCase() ? [dirs.plans] : [dirs.plans, home]
}

/**
 * Путь к плану из журнала — только внутри папок планов. Его пишет модель (вход любого tool_use), а панель читает
 * план, отметки и улики сама, раз в 2–15 с: подложенный `\\хост\share\план.md` отдавал бы хосту NTLM-хеш.
 */
export function isPlanPathAllowed(p: string, planDirs: readonly string[]): boolean {
  return !isBlockedPath(p, planDirs) && planDirs.some((d) => isInsideDir(p, d))
}

/** Каталог с транскриптами субагентов сессии: <session>.jsonl -> <session>/subagents */
export function subagentsDirFor(sessionFile: string): string {
  return join(dirname(sessionFile), basename(sessionFile, '.jsonl'), 'subagents')
}

/** Имя папки проекта в ~/.claude/projects: всё, кроме букв и цифр, — дефис. */
export function encodeProjectPath(absPath: string): string {
  return absPath.replace(/[^a-zA-Z0-9]/g, '-')
}

/** Файлы задач семьи Task*: ~/.claude/tasks/<sessionId>/<n>.json */
export function taskDirFor(dirs: ClaudeDirs, sessionId: string): string {
  return join(dirs.tasks, sessionId)
}

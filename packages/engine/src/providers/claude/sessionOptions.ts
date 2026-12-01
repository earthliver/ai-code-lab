import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { isDangerousPath } from '@efpat/shared/dangerousPath'

/** Сколько имён серверов из чужих .mcp.json выключать явно: больше — это уже не настройка проекта, а мусор. */
const MAX_NAMES = 50

/**
 * Имена MCP-серверов из `.mcp.json` рабочей папки и всех её предков — Claude Code ищет его вверх по дереву.
 * Сетевые пути не читаем (F8), битый или чужой формат — пусто.
 */
export function projectMcpNames(cwd: string): string[] {
  if (!cwd || isDangerousPath(cwd)) return []
  const names = new Set<string>()
  let dir = resolve(cwd)
  for (;;) {
    let raw: string | null = null
    try {
      raw = readFileSync(join(dir, '.mcp.json'), 'utf8')
    } catch {
      // нет файла или не читается — дальше вверх
    }
    if (raw !== null) {
      try {
        const servers = (JSON.parse(raw) as { mcpServers?: unknown })?.mcpServers
        if (servers && typeof servers === 'object' && !Array.isArray(servers)) for (const n of Object.keys(servers)) names.add(n)
      } catch {
        // битый JSON — серверов из него Claude Code тоже не поднимет
      }
    }
    if (names.size >= MAX_NAMES) break
    const up = dirname(dir)
    if (up === dir) break
    dir = up
  }
  return [...names].slice(0, MAX_NAMES)
}

/** Файлы памяти проекта: Claude Code читает их в рабочей папке и во всех её предках. */
const MEMORY_FILES = ['CLAUDE.md', 'CLAUDE.local.md', join('.claude', 'CLAUDE.md'), '.mcp.json']
/** Настройки проекта — только в самой рабочей папке. */
const SETTINGS_FILES = [join('.claude', 'settings.json'), join('.claude', 'settings.local.json')]
/** Сколько найденных файлов называть: длиннее — уже не подсказка. */
const MAX_FILES = 8

/**
 * Что недоверенная папка не загрузит: файлы проекта в ней и её предках (полные пути). Пусто — терять нечего, и
 * предупреждать не о чем. Профиль пользователя — исключение: `~/.claude/settings.json` и `~/.claude/CLAUDE.md` —
 * настройки и память пользователя, они грузятся и без доверия. Сетевые пути не читаем (F8).
 */
export function projectFiles(cwd: string, home: string = homedir()): string[] {
  if (!cwd || isDangerousPath(cwd)) return []
  const same = (a: string, b: string) => resolve(a).toLowerCase() === resolve(b).toLowerCase()
  const userOwned = (dir: string, f: string) => same(dir, home) && f.startsWith('.claude')
  const found: string[] = []
  const start = resolve(cwd)
  let dir = start
  for (;;) {
    const names = dir === start ? [...MEMORY_FILES, ...SETTINGS_FILES] : MEMORY_FILES
    for (const f of names) if (!userOwned(dir, f) && existsSync(join(dir, f))) found.push(join(dir, f))
    if (found.length >= MAX_FILES) break
    const up = dirname(dir)
    if (up === dir) break
    dir = up
  }
  return found.slice(0, MAX_FILES)
}

/**
 * Что Claude Code грузит из рабочей папки. Доверенная — всё (user, project, local). Недоверенная (F3) — только
 * настройки пользователя: без хуков, env, allow-правил проекта. MCP-серверы проекта (`.mcp.json` папки и предков)
 * выключены поимённо, а пользовательские (~/.claude.json, плагины, коннекторы claude.ai) остаются.
 *
 * `strictMcpConfig` здесь нельзя: он выключает **все** MCP, кроме переданных в `mcpServers`, — в том числе
 * пользовательские (sdk.d.ts, strictMcpConfig). С ним в 0.9.3b все чаты остались без MCP: доверенных папок нет.
 */
export function folderSettings(o: { trusted: boolean; cwd: string; envLayer: Record<string, string> }): {
  settingSources: ('user' | 'project' | 'local')[]
  settings: { env: Record<string, string>; enableAllProjectMcpServers?: boolean; disabledMcpjsonServers?: string[] }
} {
  if (o.trusted) return { settingSources: ['user', 'project', 'local'], settings: { env: o.envLayer } }
  return {
    settingSources: ['user'],
    settings: { env: o.envLayer, enableAllProjectMcpServers: false, disabledMcpjsonServers: projectMcpNames(o.cwd) },
  }
}

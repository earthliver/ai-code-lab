import { homedir } from 'node:os'
import { parse, resolve } from 'node:path'
import type { PermissionUpdate } from '@anthropic-ai/claude-agent-sdk'
import { t } from '@efpat/shared/i18n'

/** инструменты, правило на которые без уточнения разрешает всё (любая команда, любой файл, любой адрес) */
const GENERAL_TOOLS = new Set(['Bash', 'PowerShell', 'Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'Task', 'Agent'])

/** уточнение из одних шаблонов и разделителей: `*`, `:*`, `**`, `/**`, `//**`, `~/**` */
const WILDCARD_ONLY = /^[\s*:/\\~.]*$/

function isBroadRule(toolName: string, ruleContent: string | undefined): boolean {
  const content = ruleContent?.trim() ?? ''
  if (content) return WILDCARD_ONLY.test(content)
  // весь MCP-сервер, а не один его инструмент: имя сервера — всё до следующего «__» (одиночное «_» в нём бывает)
  if (/^mcp__(?:(?!__).)+(?:__\*)?$/.test(toolName)) return true
  return GENERAL_TOOLS.has(toolName)
}

function isBroadDir(dir: string): boolean {
  const abs = resolve(dir)
  // macOS: корень тома /Volumes/<имя> — тот же «целый диск»
  if (process.platform === 'darwin' && /^\/volumes\/[^/]+\/?$/i.test(abs)) return true
  return parse(abs).root === abs || abs.toLowerCase() === resolve(homedir()).toLowerCase()
}

/**
 * Правило шире, чем стоит записывать навсегда одним щелчком: вся команда оболочки, все файлы,
 * весь MCP-сервер, корень диска или профиль, отключение проверок.
 */
export function isBroadUpdate(u: PermissionUpdate): boolean {
  if (u.type === 'addRules' || u.type === 'replaceRules') return u.behavior === 'allow' && u.rules.some((r) => isBroadRule(r.toolName, r.ruleContent))
  if (u.type === 'addDirectories') return u.directories.some(isBroadDir)
  if (u.type === 'setMode') return u.mode === 'bypassPermissions'
  return false
}

const ruleText = (r: { toolName: string; ruleContent?: string }) => (r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName)

/** что запишет «Всегда» — по строке на правило, с местом записи */
export function describeUpdates(list: PermissionUpdate[]): { text: string; destination: string }[] {
  const out: { text: string; destination: string }[] = []
  for (const u of list) {
    const destination = u.destination
    if (u.type === 'addRules' || u.type === 'replaceRules') {
      for (const r of u.rules)
        out.push({
          text: u.behavior === 'allow' ? ruleText(r) : t('{behavior}: {rule}', { behavior: u.behavior === 'deny' ? t('запрет') : t('спрашивать'), rule: ruleText(r) }),
          destination,
        })
    } else if (u.type === 'removeRules') {
      for (const r of u.rules) out.push({ text: t('убрать правило {rule}', { rule: ruleText(r) }), destination })
    } else if (u.type === 'setMode') {
      out.push({ text: t('режим «{mode}»', { mode: u.mode }), destination })
    } else if (u.type === 'addDirectories') {
      for (const d of u.directories) out.push({ text: t('доступ к папке {dir}', { dir: d }), destination })
    } else {
      for (const d of u.directories) out.push({ text: t('убрать доступ к папке {dir}', { dir: d }), destination })
    }
  }
  return out
}

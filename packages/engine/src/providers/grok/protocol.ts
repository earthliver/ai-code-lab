/**
 * Grok Build (`grok -p`, формат streaming-messages-json = формат stream-json Claude Code).
 * Чат Grok — без инструментов, файлов и рабочей папки (агента на Grok здесь нет), и процесс это держит сам:
 *  - своя папка GROK_HOME аккаунта (никогда не ~/.grok), наш config.toml: ни одного MCP-сервера,
 *    совместимость с Claude/Cursor/Codex выключена, фоновые функции, хранящие текст, выключены;
 *  - requirements.toml закрепляет allow_managed_hooks_only (хуки ~/.claude не исполняются);
 *  - `--tools search_tool` (пустой `--tools ""` — это «без фильтра»!), без веб-поиска, субагентов, плана, памяти;
 *  - перед стартом `grok inspect --json`; в потоке — init только с мета-инструментами, любой вызов
 *    инструмента кроме search_tool и любой хук — процесс убивается.
 * Проверено вживую на Grok Build 1.0.3.
 */
import { join } from 'node:path'
import type { AccountIdentity } from '@efpat/shared/accounts'
import { lang, t } from '@efpat/shared/i18n'

export const GROK_META_TOOLS = ['search_tool', 'use_tool']

const COMPAT_ENV = ['CLAUDE', 'CURSOR', 'CODEX'].flatMap((v) => ['MCPS', 'HOOKS', 'RULES', 'SKILLS', 'AGENTS', 'SESSIONS'].map((s) => `GROK_${v}_${s}_ENABLED`))

// i18n-ignore: комментарий в файле настроек Grok (сравнивается с файлом на диске), не интерфейс
export const GROK_REQUIREMENTS_TOML = ['# Пишет AI Code Lab перед каждым запуском; правки перезаписываются.', 'allow_managed_hooks_only = true', ''].join('\n')

export function grokConfigToml(grokHome: string): string {
  const q = (s: string) => JSON.stringify(s.replace(/\\/g, '/'))
  const off = (vendor: string, cells: string[]) => `[compat.${vendor}]\n${cells.map((c) => `${c} = false`).join('\n')}\n`
  return [
    '# Пишет AI Code Lab перед каждым запуском; правки перезаписываются.', // i18n-ignore: комментарий в файле настроек Grok
    '[cli]\nauto_update = false\n',
    '[workflows]\nenabled = false\n',
    '[features]\nsession_search = false\nsession_recap = false\nturn_summary = false\ntitle_refresh = false\nfeedback = false\ncodebase_indexing = false\ntelemetry = false\n',
    `[skills]\nignore = [${q(join(grokHome, 'bundled'))}]\n`,
    off('claude', ['skills', 'rules', 'agents', 'mcps', 'hooks', 'sessions']),
    off('cursor', ['skills', 'rules', 'agents', 'mcps', 'hooks', 'sessions']),
    off('codex', ['sessions']),
  ].join('\n')
}

/** Окружение grok: изолированная папка, телеметрия и автообновление выключены. */
export function grokEnv(base: Record<string, string>, home: string): Record<string, string> {
  const env: Record<string, string> = {}
  // свои GROK_* пользователя (в т.ч. путь к его файлу входа) до процесса не доходят
  for (const [k, v] of Object.entries(base)) if (!k.startsWith('GROK_')) env[k] = v
  env.GROK_HOME = home
  for (const k of COMPAT_ENV) env[k] = 'false'
  env.GROK_MANAGED_MCPS_ENABLED = 'false'
  env.GROK_TELEMETRY_ENABLED = 'false'
  env.GROK_TELEMETRY_TRACE_UPLOAD = 'false'
  env.GROK_TELEMETRY_MIXPANEL_ENABLED = 'false'
  env.GROK_DISABLE_AUTOUPDATER = '1'
  env.GROK_WORKFLOWS = '0'
  env.GROK_MEMORY = '0'
  return env
}

/** Почта аккаунта в auth.json Grok: прямое поле или claim одного из JWT. Сам токен не показывается нигде. */
export function grokIdentity(authJson: string): AccountIdentity | null {
  const emails: string[] = []
  const visit = (v: unknown, key = ''): void => {
    if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) visit(x, k)
      return
    }
    if (typeof v !== 'string') return
    if (/mail/i.test(key) && /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(v)) emails.push(v)
    if (/^eyJ[\w-]+\.eyJ[\w-]+\./.test(v)) {
      try {
        const claims = JSON.parse(Buffer.from(v.split('.')[1]!, 'base64url').toString('utf8')) as Record<string, unknown>
        if (typeof claims.email === 'string') emails.push(claims.email)
      } catch {
        // не JWT
      }
    }
  }
  try {
    visit(JSON.parse(authJson))
  } catch {
    return null
  }
  const uniq = [...new Set(emails.map((e) => e.toLowerCase()))]
  return uniq.length === 1 ? { email: uniq[0], plan: 'SuperGrok Business' } : null
}

export type GrokLine =
  | { kind: 'init'; tools: string[]; mcpServers: { name: string; status: string }[]; skills: string[]; model?: string }
  | { kind: 'text'; text: string }
  | { kind: 'thinking'; text: string }
  | { kind: 'tool'; name: string; input: unknown }
  | { kind: 'hook'; name: string }
  | { kind: 'result'; ok: boolean; text: string; error?: string; usage: { input: number; output: number; cacheRead: number }; costUsd?: number; stop?: string }
  | { kind: 'ignore' }

export function parseGrokLine(line: string): GrokLine {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let r: any
  try {
    r = JSON.parse(line.replace(/^﻿/, ''))
  } catch {
    return { kind: 'ignore' }
  }
  if (!r || typeof r !== 'object') return { kind: 'ignore' }
  if (r.type === 'system' && /hook/i.test(String(r.subtype ?? ''))) return { kind: 'hook', name: String(r.hook_name ?? r.hook_event ?? r.subtype) }
  if (r.type === 'system' && r.subtype === 'init')
    return {
      kind: 'init',
      tools: Array.isArray(r.tools) ? r.tools.map(String) : [],
      mcpServers: Array.isArray(r.mcp_servers) ? r.mcp_servers.map((s: { name?: unknown; status?: unknown }) => ({ name: String(s.name ?? ''), status: String(s.status ?? '') })) : [],
      skills: Array.isArray(r.skills) ? r.skills.map(String) : [],
      model: typeof r.model === 'string' ? r.model : undefined,
    }
  if (r.type === 'stream_event' && r.event?.type === 'content_block_delta') {
    const d = r.event.delta ?? {}
    if (d.type === 'text_delta' && typeof d.text === 'string') return { kind: 'text', text: d.text }
    if (d.type === 'thinking_delta' && typeof d.thinking === 'string') return { kind: 'thinking', text: d.thinking }
    return { kind: 'ignore' }
  }
  if (r.type === 'assistant' && Array.isArray(r.message?.content)) {
    const tool = r.message.content.find((b: { type?: string }) => b?.type === 'tool_use')
    if (tool) return { kind: 'tool', name: String(tool.name ?? ''), input: tool.input }
    return { kind: 'ignore' }
  }
  if (r.type === 'result') {
    const u = r.usage ?? {}
    return {
      kind: 'result',
      ok: !r.is_error && (r.subtype === 'success' || r.subtype === undefined),
      text: typeof r.result === 'string' ? r.result : '',
      error: r.is_error ? String(r.result ?? r.subtype ?? t('ошибка')) : undefined,
      usage: { input: Number(u.input_tokens ?? 0), output: Number(u.output_tokens ?? 0), cacheRead: Number(u.cache_read_input_tokens ?? 0) },
      costUsd: typeof r.total_cost_usd === 'number' ? r.total_cost_usd : undefined,
      stop: typeof r.stop_reason === 'string' ? r.stop_reason : undefined,
    }
  }
  return { kind: 'ignore' }
}

/** init: только мета-инструменты, ни одного MCP-сервера, ни одного скила. */
export function checkGrokInit(init: Extract<GrokLine, { kind: 'init' }>): string[] {
  const problems: string[] = []
  const extra = init.tools.filter((name) => !GROK_META_TOOLS.includes(name))
  if (extra.length) problems.push(t('лишние инструменты: {names}', { names: extra.join(', ') }))
  if (init.mcpServers.length) problems.push(t('MCP-серверы: {names}', { names: init.mcpServers.map((s) => s.name).join(', ') }))
  if (init.skills.length) problems.push(t('загружены скилы: {names}', { names: init.skills.slice(0, 5).join(', ') }))
  return problems
}

interface InspectReport {
  projectInstructions?: unknown[]
  mcpServers?: { name: string; disabled?: boolean }[]
  skills?: { name: string; disabled?: boolean }[]
  plugins?: unknown[]
  marketplaces?: unknown[]
  hooks?: { event: string; source?: { type?: string } }[]
  configSources?: { layers?: { path?: string }[] }
  externalCompat?: { cells?: { vendor: string; surface: string; enabled: boolean }[] }
  permissions?: { enforced?: { setting?: string; enabled?: boolean; source?: string }[] }
}

/** Что должен показать `grok inspect --json` до старта: ничего чужого, только наши два файла и закреплённые хуки. */
export function checkInspectReport(r: InspectReport, ourFiles: string[]): string[] {
  const ours = ourFiles.map((p) => p.toLowerCase())
  const problems: string[] = []
  if (r.projectInstructions?.length) problems.push(t('инструкции проекта: {n}', { n: r.projectInstructions.length }))
  const servers = (r.mcpServers ?? []).filter((s) => !s.disabled)
  if (servers.length) problems.push(t('включены MCP-серверы: {names}', { names: servers.map((s) => s.name).join(', ') }))
  const skills = (r.skills ?? []).filter((s) => !s.disabled)
  if (skills.length) problems.push(t('включены скилы: {names}', { names: skills.map((s) => s.name).join(', ') }))
  if (r.plugins?.length) problems.push(t('установлены плагины'))
  if (r.marketplaces?.length) problems.push(t('настроены маркетплейсы'))
  const on = (r.externalCompat?.cells ?? []).filter((c) => c.enabled)
  if (on.length) problems.push(t('включена совместимость: {names}', { names: on.map((c) => `${c.vendor}.${c.surface}`).join(', ') }))
  const extraLayers = (r.configSources?.layers ?? []).map((l) => (l.path ?? '').toLowerCase()).filter((p) => !ours.includes(p))
  if (extraLayers.length) problems.push(t('чужие файлы настроек: {files}', { files: extraLayers.join(', ') }))
  const pinned = (r.permissions?.enforced ?? []).some((e) => e.setting === 'nonManagedHooks' && e.enabled === false && ours.includes((e.source ?? '').toLowerCase()))
  if (!pinned) {
    const listed = (r.hooks ?? []).map((h) => `${h.event} (${h.source?.type ?? '?'})`).join(', ')
    problems.push(listed ? t('не действует запрет хуков allow_managed_hooks_only; хуки: {hooks}', { hooks: listed }) : t('не действует запрет хуков allow_managed_hooks_only'))
  }
  return problems
}

/** История разговора одним сообщением: Grok Build не держит процесс между ходами. */
export function replayPrompt(messages: { role: 'user' | 'assistant'; text: string }[]): string {
  const last = messages[messages.length - 1]
  if (!last) return ''
  const earlier = messages.slice(0, -1)
  if (!earlier.length) return last.text
  const w = lang() === 'en' ? REPLAY_EN : REPLAY_RU
  const lines = earlier.map((m) => `${m.role === 'user' ? w.user : w.assistant}:\n${m.text}`)
  return [w.intro, '<conversation>', lines.join('\n\n'), '</conversation>', '', w.next, last.text].join('\n')
}

// обёртка истории — текст для модели, на языке интерфейса (русский — как было)
const REPLAY_EN = {
  user: 'User',
  assistant: 'Assistant',
  intro: 'Below is the earlier part of our conversation. Continue it: answer the user’s new message.',
  next: 'New message from the user:',
}
const REPLAY_RU = {
  user: 'Пользователь', // i18n-ignore
  assistant: 'Ассистент', // i18n-ignore
  intro: 'Ниже — предыдущая часть нашего разговора. Продолжи его: ответь на новое сообщение пользователя.', // i18n-ignore
  next: 'Новое сообщение пользователя:', // i18n-ignore
}

// подсказка «обычно по-русски» — только для русского интерфейса
export const GROK_SYSTEM =
  `You are Grok inside the app AI Code Lab. Answer in the user’s language${lang() === 'en' ? '' : ' (usually Russian)'}, concisely, with Markdown where it helps. ` +
  'You have no tools, no files and no web search in this session: work with what the user pastes into the chat.'

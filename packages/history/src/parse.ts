import { sessionTitle } from '@efpat/shared/agent'
import { cleanText, clip } from './text'

/**
 * Разбор одной записи журнала Claude Code 2.1.x в сообщения индекса. Формат не документирован —
 * разбор терпимый: неизвестные записи пропускаются, а смена логики поднимает PARSER_VERSION
 * (файлы переиндексируются в фоне).
 */
export const PARSER_VERSION = 4

export type MsgKind =
  | 'title'
  | 'prompt'
  | 'queued_prompt'
  | 'user_choice'
  | 'answer'
  | 'thinking'
  | 'tool_call'
  | 'tool_result'
  | 'command'
  | 'command_output'
  | 'bash'
  | 'compact_summary'
  | 'subagent_prompt'
  | 'subagent_answer'
  | 'plan'
  | 'system'
  | 'api_error'
  | 'interrupt'

export const FLAG = { ERROR: 1, INTERRUPTED: 2, SIDECHAIN: 4, TRUNCATED: 8, IMAGE: 16 } as const

export interface ParsedMsg {
  uuid: string
  block: number
  kind: MsgKind
  ts: number
  model?: string
  tool?: string
  /** tool_use_id у вызова и результата, task-id у итога субагента */
  ref?: string
  flags: number
  /** текст для показа и поиска (очищенный, обрезанный) */
  body: string
  /** пути файлов — столбец extra в полнотекстовом индексе */
  paths?: string[]
  /** данные для просмотра: ввод инструмента, родитель запроса и т.п. */
  data?: Record<string, unknown>
}

export interface SessionPatch {
  ts?: number
  cwd?: string
  branch?: string
  version?: string
  entrypoint?: string
  model?: string
  aiTitle?: string
  customTitle?: string
  lastPrompt?: string
  prUrl?: string
  costUsd?: number
  planPath?: string
  skills?: string[]
  slug?: string
  /** аккаунт: папка журнала Claude (основной вход — claude-main) или аккаунт чата приложения */
  account?: string
}

export interface UsageRow {
  messageId: string
  /** время ответа — для статистики по дням */
  ts?: number
  /** субагент ('' — основной агент) */
  agentId?: string
  model?: string
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export interface FileTouch {
  path: string
  tool: string
  ts: number
}

export interface AgentLaunch {
  agentId: string
  toolUseId?: string
  description?: string
  model?: string
}

export interface AgentEnd {
  agentId: string
  status?: string
  summary?: string
  ts: number
}

export interface Parsed {
  msgs: ParsedMsg[]
  patch: SessionPatch
  usage?: UsageRow
  touches: FileTouch[]
  launch?: AgentLaunch
  end?: AgentEnd
}

/** Сколько текста каждого вида хранится в индексе (полностью — всегда в исходном файле). */
export const LIMITS: Record<MsgKind, [number, number]> = {
  title: [1000, 0],
  prompt: [64_000, 0],
  queued_prompt: [64_000, 0],
  user_choice: [16_000, 0],
  answer: [64_000, 0],
  thinking: [16_000, 0],
  tool_call: [4_000, 0],
  tool_result: [2_000, 500],
  command: [4_000, 0],
  command_output: [2_000, 0],
  bash: [4_000, 0],
  compact_summary: [64_000, 0],
  subagent_prompt: [64_000, 0],
  subagent_answer: [64_000, 0],
  plan: [64_000, 0],
  system: [16_000, 0],
  api_error: [2_000, 0],
  interrupt: [200, 0],
}

const RESULT_LIMITS: Record<string, [number, number]> = {
  Read: [1_000, 0],
  Bash: [1_500, 500],
  PowerShell: [1_500, 500],
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type J = any

const tag = (s: string, name: string): string | undefined => {
  const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(s)
  return m ? m[1]!.trim() : undefined
}

function flattenResult(content: J): [string, number] {
  if (typeof content === 'string') return [content, 0]
  if (!Array.isArray(content)) return ['', 0]
  let images = 0
  const parts: string[] = []
  for (const b of content) {
    if (b?.type === 'text' && typeof b.text === 'string') parts.push(b.text)
    else if (b?.type === 'image') images++
    else if (b?.type === 'tool_reference' && b.tool_name) parts.push(String(b.tool_name))
    else if (b?.type === 'document') parts.push('[документ]') // i18n-ignore текст в индексе
  }
  return [parts.join('\n'), images]
}

const str = (v: unknown, max = 4000): string | undefined => (typeof v === 'string' ? (v.length > max ? `${v.slice(0, max)}…` : v) : undefined)

/** Ввод инструмента для просмотра: длинные строки обрезаются, вложенность ограничена. */
function clipInput(v: J, depth = 0, max = 2000): J {
  // ввод инструмента показывается в транскрипте как есть — ключи и почта в нём тоже маскируются
  if (typeof v === 'string') return cleanText(v.length > max ? `${v.slice(0, max)}…` : v)
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => clipInput(x, depth + 1, Math.max(500, max / 2)))
  if (v && typeof v === 'object') {
    if (depth > 4) return '{…}'
    const out: Record<string, J> = {}
    for (const [k, x] of Object.entries(v).slice(0, 40)) out[k] = clipInput(x, depth + 1, max)
    return out
  }
  return v
}

/** Короткая строка о вызове инструмента — она и ищется. */
export function toolHeadline(name: string, input: J): string {
  const i = input ?? {}
  switch (name) {
    case 'Bash':
    case 'PowerShell':
      return [i.command, i.description].filter(Boolean).join('\n')
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
      return String(i.file_path ?? '')
    case 'NotebookEdit':
      return String(i.notebook_path ?? i.file_path ?? '')
    case 'Grep':
      return [i.pattern, i.path, i.glob].filter(Boolean).join(' ')
    case 'Glob':
      return [i.pattern, i.path].filter(Boolean).join(' ')
    case 'WebFetch':
      return [i.url, i.prompt].filter(Boolean).join('\n')
    case 'WebSearch':
      return String(i.query ?? '')
    case 'Agent':
    case 'Task':
      return [i.description, i.subagent_type].filter(Boolean).join(' · ')
    case 'Skill':
      return [i.skill ?? i.command, i.args].filter(Boolean).join(' ')
    case 'TodoWrite':
      return Array.isArray(i.todos) ? i.todos.map((t: J) => t?.content).filter(Boolean).join('\n') : ''
    case 'ExitPlanMode':
      return `План ${i.planFilePath ?? ''}`.trim() // i18n-ignore текст в индексе
    case 'AskUserQuestion':
      return Array.isArray(i.questions) ? i.questions.map((q: J) => q?.question).filter(Boolean).join('\n') : ''
    default: {
      const s = JSON.stringify(i)
      return s && s !== '{}' ? s.slice(0, 600) : ''
    }
  }
}

const TOUCH_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Read'])

export class RecordParser {
  /** tool_use_id → имя инструмента (для вида и лимита результата) */
  readonly toolNames = new Map<string, string>()
  private firstAgentPrompt: boolean

  constructor(private readonly agentFile: boolean, seenAgentPrompt = false) {
    this.firstAgentPrompt = !seenAgentPrompt
  }

  parse(r: J): Parsed {
    const out: Parsed = { msgs: [], patch: {}, touches: [] }
    if (!r || typeof r !== 'object') return out
    const ts = r.timestamp ? Date.parse(r.timestamp) : NaN
    const p = out.patch
    if (Number.isFinite(ts)) p.ts = ts
    if (typeof r.cwd === 'string') p.cwd = r.cwd
    if (typeof r.gitBranch === 'string' && r.gitBranch !== 'HEAD') p.branch = r.gitBranch
    if (typeof r.version === 'string') p.version = r.version
    if (typeof r.entrypoint === 'string') p.entrypoint = r.entrypoint
    if (typeof r.slug === 'string') p.slug = r.slug
    const uuid = typeof r.uuid === 'string' ? r.uuid : undefined
    const side = this.agentFile || r.isSidechain ? FLAG.SIDECHAIN : 0
    const when = Number.isFinite(ts) ? ts : 0

    const push = (m: Omit<ParsedMsg, 'flags' | 'body' | 'uuid' | 'ts'> & { text: string; flags?: number }) => {
      if (!uuid) return
      const [lh, lt] = m.kind === 'tool_result' && m.tool && RESULT_LIMITS[m.tool] ? RESULT_LIMITS[m.tool]! : LIMITS[m.kind]
      const rough = m.text.length > 4 * (lh + lt) ? `${m.text.slice(0, 2 * lh)}
${m.text.slice(-2 * lt - 1)}` : m.text
      const [body, cut0] = clip(cleanText(rough), lh, lt)
      const cut = cut0 || rough !== m.text
      if (!body.trim() && m.kind !== 'tool_result') return
      const { text: _t, flags, ...rest } = m
      out.msgs.push({ ...rest, uuid, ts: when, body, flags: (flags ?? 0) | side | (cut ? FLAG.TRUNCATED : 0) })
    }

    switch (r.type) {
      case 'user':
        this.user(r, push, out)
        break
      case 'assistant':
        this.assistant(r, push, out, when)
        break
      case 'attachment': {
        const a = r.attachment ?? {}
        if (a.type === 'queued_command' && (a.commandMode ?? 'prompt') === 'prompt' && !a.isMeta && (a.origin?.kind ?? 'human') === 'human') {
          const [text, images] = typeof a.prompt === 'string' ? [a.prompt, 0] : flattenResult(a.prompt)
          if (text && !text.trimStart().startsWith('<'))
            push({ kind: 'queued_prompt', block: 0, text, flags: images ? FLAG.IMAGE : 0, data: images ? { images } : undefined })
        }
        else if (a.type === 'plan_file_reference' && typeof a.planFilePath === 'string' && !a.isSubAgent) p.planPath = a.planFilePath
        else if (a.type === 'skill_listing' && Array.isArray(a.names)) p.skills = a.names.filter((n: J) => typeof n === 'string')
        break
      }
      case 'system':
        switch (r.subtype) {
          case 'compact_boundary':
            push({ kind: 'system', tool: 'compact', block: 0, text: 'Контекст сжат', data: { trigger: r.compactMetadata?.trigger, preTokens: r.compactMetadata?.preTokens } }) // i18n-ignore текст в индексе
            break
          case 'api_error':
            push({ kind: 'api_error', block: 0, flags: FLAG.ERROR, text: String(r.error?.formatted ?? r.error?.message ?? 'Ошибка API') }) // i18n-ignore текст в индексе
            break
          case 'local_command':
            if (typeof r.content === 'string') this.userText(r.content, push, 0)
            break
          case 'informational':
          case 'away_summary':
          case 'model_refusal_fallback':
            if (typeof r.content === 'string') push({ kind: 'system', tool: r.subtype, block: 0, text: r.content })
            break
        }
        break
      case 'custom-title':
        if (typeof r.customTitle === 'string') p.customTitle = r.customTitle
        break
      case 'ai-title':
        // заголовок придумала модель по тексту пользователя — без управляющих и невидимых символов, как на вкладке
        if (typeof r.aiTitle === 'string') p.aiTitle = sessionTitle(r.aiTitle)
        break
      case 'last-prompt':
        if (typeof r.lastPrompt === 'string') p.lastPrompt = r.lastPrompt
        break
      case 'pr-link':
        if (typeof r.prUrl === 'string') p.prUrl = r.prUrl
        break
      case 'cost-state':
        if (typeof r.totalCostUSD === 'number') p.costUsd = r.totalCostUSD
        break
    }
    return out
  }

  private user(r: J, push: Pusher, out: Parsed): void {
    const c = r.message?.content
    if (r.isCompactSummary) {
      const text = typeof c === 'string' ? c : flattenResult(c)[0]
      push({ kind: 'compact_summary', block: 0, text })
      return
    }
    if (typeof c === 'string') {
      if (!r.isMeta) this.userText(c, push, 0, r)
      return
    }
    if (!Array.isArray(c)) return
    const images = c.filter((b: J) => b?.type === 'image').length
    c.forEach((b: J, i: number) => {
      if (b?.type === 'text' && typeof b.text === 'string' && !r.isMeta) this.userText(b.text, push, i, r, images)
      else if (b?.type === 'tool_result') {
        const tool = this.toolNames.get(b.tool_use_id)
        const [text, imgs] = flattenResult(b.content)
        push({
          kind: 'tool_result',
          block: i,
          tool,
          ref: b.tool_use_id,
          text: text || (imgs ? `[изображений: ${imgs}]` : ''), // i18n-ignore текст в индексе
          flags: (b.is_error ? FLAG.ERROR : 0) | (imgs ? FLAG.IMAGE : 0),
        })
      }
    })
    const tur = r.toolUseResult
    if (tur && typeof tur === 'object') {
      if (tur.answers && typeof tur.answers === 'object') {
        const lines = Object.entries(tur.answers).map(([q, a]) => `${q} — ${String(a)}`)
        if (lines.length) push({ kind: 'user_choice', block: 1000, text: lines.join('\n') })
      }
      if (typeof tur.agentId === 'string' && tur.status === 'async_launched')
        out.launch = { agentId: tur.agentId, description: str(tur.description, 300), model: str(tur.resolvedModel, 80) }
      if (typeof tur.agentId === 'string' && Array.isArray(c)) {
        const res = c.find((b: J) => b?.type === 'tool_result')
        if (res && out.launch) out.launch.toolUseId = res.tool_use_id
        else if (res && !out.launch) out.launch = { agentId: tur.agentId, toolUseId: res.tool_use_id }
      }
    }
  }

  /** Текст от «пользователя»: настоящий запрос или служебная вставка (команда, итог субагента, прерывание). */
  private userText(t: string, push: Pusher, block: number, r?: J, images = 0): void {
    const s = t.trimStart()
    if (s.startsWith('<task-notification>')) {
      const id = tag(s, 'task-id')
      const summary = tag(s, 'summary') ?? ''
      const result = tag(s, 'result') ?? ''
      push({ kind: 'subagent_answer', block, ref: id, text: [summary, result].filter(Boolean).join('\n\n'), data: { status: tag(s, 'status') } })
      return
    }
    if (s.includes('<command-name>')) {
      const name = tag(s, 'command-name') ?? ''
      const args = tag(s, 'command-args') ?? ''
      push({ kind: 'command', block, text: `${name} ${args}`.trim() })
      return
    }
    // команда «!» и её вывод — только от человека (у сообщений Code Lab origin пустой, у CLI — human): текст с другим
    // источником (входящий канал, хук) с <bash-input> в начале показывался бы карточкой «запустил пользователь»
    const fromHuman = !r?.origin?.kind || r.origin.kind === 'human'
    if (s.startsWith('<local-command-stdout>') || (fromHuman && (s.startsWith('<bash-stdout>') || s.startsWith('<bash-stderr>')))) {
      push({ kind: 'command_output', block, text: s.replace(/<\/?(local-command-stdout|bash-stdout|bash-stderr)>/g, '').trim() })
      return
    }
    if (fromHuman && s.startsWith('<bash-input>')) {
      push({ kind: 'bash', block, text: tag(s, 'bash-input') ?? '' })
      return
    }
    if (s.startsWith('<local-command-caveat>') || s.startsWith('<system-reminder>') || s.startsWith('[SYSTEM NOTIFICATION')) return
    if (/^\[Request interrupted/.test(s)) {
      push({ kind: 'interrupt', block, text: 'Прервано пользователем', flags: FLAG.INTERRUPTED }) // i18n-ignore текст в индексе
      return
    }
    const kindOrigin = r?.origin?.kind
    if (this.agentFile) {
      push({ kind: 'subagent_prompt', block, text: t, data: { first: this.firstAgentPrompt } })
      this.firstAgentPrompt = false
      return
    }
    if (kindOrigin && kindOrigin !== 'human') {
      push({ kind: 'system', tool: String(kindOrigin), block, text: t })
      return
    }
    push({
      kind: 'prompt',
      block,
      text: t,
      flags: images ? FLAG.IMAGE : 0,
      data: { parent: r?.parentUuid ?? null, images: images || undefined, source: r?.promptSource },
    })
  }

  private assistant(r: J, push: Pusher, out: Parsed, ts: number): void {
    const m = r.message ?? {}
    const model = typeof m.model === 'string' && !m.model.startsWith('<') ? m.model : undefined
    if (model) out.patch.model = model
    if (r.isApiErrorMessage) {
      const [text] = flattenResult(m.content)
      push({ kind: 'api_error', block: 0, flags: FLAG.ERROR, text: text || String(r.error ?? 'Ошибка API') }) // i18n-ignore текст в индексе
      return
    }
    const u = m.usage
    if (typeof m.id === 'string' && u && typeof u === 'object')
      out.usage = {
        messageId: m.id,
        ts: ts || undefined,
        model,
        input: Number(u.input_tokens ?? 0),
        output: Number(u.output_tokens ?? 0),
        cacheRead: Number(u.cache_read_input_tokens ?? 0),
        cacheWrite: Number(u.cache_creation_input_tokens ?? 0),
      }
    if (!Array.isArray(m.content)) return
    m.content.forEach((b: J, i: number) => {
      if (b?.type === 'text' && typeof b.text === 'string') push({ kind: 'answer', block: i, model, text: b.text })
      else if (b?.type === 'thinking' && typeof b.thinking === 'string' && b.thinking.trim()) push({ kind: 'thinking', block: i, model, text: b.thinking })
      else if (b?.type === 'tool_use' && typeof b.name === 'string') {
        const name: string = b.name
        const input = b.input ?? {}
        this.toolNames.set(b.id, name)
        const fp = input.file_path ?? input.notebook_path
        push({
          kind: 'tool_call',
          block: i,
          model,
          tool: name,
          ref: b.id,
          text: toolHeadline(name, input) || name,
          paths: typeof fp === 'string' ? [fp] : undefined,
          data: { input: clipInput(input) },
        })
        if (typeof fp === 'string' && TOUCH_TOOLS.has(name)) out.touches.push({ path: fp, tool: name, ts })
        if (name === 'ExitPlanMode' && typeof input.plan === 'string') {
          push({ kind: 'plan', block: 1000 + i, ref: b.id, text: input.plan, data: { path: input.planFilePath } })
          if (typeof input.planFilePath === 'string') out.patch.planPath = input.planFilePath
        }
      }
    })
  }
}

type Pusher = (m: Omit<ParsedMsg, 'flags' | 'body' | 'uuid' | 'ts'> & { text: string; flags?: number }) => void

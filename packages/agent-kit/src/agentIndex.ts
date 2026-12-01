import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { AgentRow, AgentStatus } from '@efpat/shared/agentkit'
import { linesOf, parseLine, readHeadTail, textFromContent, truncate, tsOf, type Rec } from './jsonl'
import { subagentsDirFor } from './paths'
import type { ScanResult } from './sessionScan'

const HEAD_BYTES = 8 * 1024
const TAIL_BYTES = 24 * 1024

export type AgentIndexOptions = {
  stalledMs: number
  showFinished: boolean
  finishedWindowMs: number
  now: number
  /** транскрипты старше этого заведомо не про работающего агента (у живой сессии — сутки) */
  aliveWindowMs: number
  /** закрытая сессия из истории: молчащий агент не «завис», а остановлен */
  history?: boolean
  /**
   * Не выбрасывать отработавших раньше окна (и транскрипты старше aliveWindowMs) — вернуть с пометкой `earlier`:
   * панель одной сессии показывает их свёрнутым списком.
   */
  keepEarlier?: boolean
}

type TailFacts = {
  lastActivityAt: number
  lastKind: 'tool_use' | 'tool_result' | 'text' | 'other'
  currentTool?: string
  lastText?: string
  model?: string
  agentType?: string
  cwd?: string
  contextTokens: number
}

type Meta = { agentType?: string; description?: string; model?: string }

type Cached = {
  sig: string
  facts: TailFacts
  promptExcerpt?: string
  startedAt?: number
  meta?: Meta
}

function readTail(lines: string[]): TailFacts {
  const facts: TailFacts = { lastActivityAt: 0, lastKind: 'other', contextTokens: 0 }
  for (const line of lines) {
    const rec = parseLine(line)
    if (!rec) continue
    const at = tsOf(rec)
    if (at && at > facts.lastActivityAt) facts.lastActivityAt = at
    if (typeof rec.attributionAgent === 'string') facts.agentType = rec.attributionAgent
    if (typeof rec.cwd === 'string') facts.cwd = rec.cwd
    const msg = rec.message as { model?: string; content?: unknown; usage?: Rec } | undefined
    if (rec.type === 'assistant') {
      if (typeof msg?.model === 'string') facts.model = msg.model
      const usage = msg?.usage
      if (usage && typeof usage.input_tokens === 'number') {
        facts.contextTokens =
          usage.input_tokens +
          (typeof usage.cache_read_input_tokens === 'number' ? usage.cache_read_input_tokens : 0) +
          (typeof usage.cache_creation_input_tokens === 'number' ? usage.cache_creation_input_tokens : 0)
      }
      const blocks = Array.isArray(msg?.content) ? (msg.content as Rec[]) : []
      let tool: string | undefined
      for (const b of blocks) if (b && b.type === 'tool_use' && typeof b.name === 'string') tool = b.name
      if (tool) {
        facts.lastKind = 'tool_use'
        facts.currentTool = tool
      } else {
        const text = textFromContent(msg?.content)
        if (text.trim()) {
          facts.lastKind = 'text'
          facts.lastText = truncate(text, 240)
          facts.currentTool = undefined
        }
      }
      continue
    }
    if (rec.type === 'user') {
      const blocks = Array.isArray(msg?.content) ? (msg.content as Rec[]) : []
      if (blocks.some((b) => b && b.type === 'tool_result')) facts.lastKind = 'tool_result'
    }
  }
  return facts
}

/**
 * Состояние агента — по последней записи его транскрипта, а не по процессу (его не видно):
 * открытый tool_use = работает, ассистентский текст без инструмента = остановился.
 * Уведомление засчитываем, только если после него агент не ожил: его можно продолжить
 * через SendMessage, и тогда тот же task-id снова в работе.
 */
function statusOf(agentId: string, facts: TailFacts, scan: ScanResult | undefined, opts: AgentIndexOptions): { status: AgentStatus; note?: string } {
  const notif = scan?.notifications.get(agentId)
  if (notif && (notif.at ?? 0) + 2000 >= facts.lastActivityAt) {
    const done = notif.status === 'completed' || notif.status === 'success'
    return { status: done ? 'finished' : 'failed', note: notif.summary }
  }
  if (facts.lastKind === 'text') return { status: 'idle' }
  if (opts.now - facts.lastActivityAt > opts.stalledMs) return { status: opts.history ? 'stopped' : 'stalled' }
  return { status: 'running' }
}

const RANK: Record<AgentStatus, number> = { running: 0, stalled: 1, idle: 2, failed: 3, stopped: 3, finished: 4 }

/**
 * Субагенты сессии из `<session>/subagents/agent-*.jsonl` (и агенты Workflow из
 * `subagents/workflows/wf_*`). Перенесено из claude-agents-view (src/agentIndex.ts);
 * добавлены кэш по размеру файла, `.meta.json` и агенты Workflow.
 */
export class AgentReader {
  private readonly cache = new Map<string, Cached>()

  async read(sessionFile: string, sessionId: string, sessionTitle: string, scan: ScanResult | undefined, opts: AgentIndexOptions): Promise<AgentRow[]> {
    const dir = subagentsDirFor(sessionFile)
    const files: { full: string; workflow?: string }[] = []
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return []
    }
    for (const e of entries) {
      if (e.isFile() && e.name.endsWith('.jsonl')) files.push({ full: join(dir, e.name) })
      else if (e.isDirectory() && e.name === 'workflows') {
        let wfs
        try {
          wfs = await readdir(join(dir, e.name), { withFileTypes: true })
        } catch {
          continue
        }
        for (const wf of wfs) {
          if (!wf.isDirectory()) continue
          let names: string[]
          try {
            names = await readdir(join(dir, e.name, wf.name))
          } catch {
            continue
          }
          for (const n of names) if (/^agent-.*\.jsonl$/.test(n)) files.push({ full: join(dir, e.name, wf.name, n), workflow: wf.name })
        }
      }
    }

    const out: AgentRow[] = []
    for (const f of files) {
      let st
      try {
        st = await stat(f.full)
      } catch {
        continue
      }
      // нулевые транскрипты бывают — иначе в списке появились бы пустые агенты
      if (st.size === 0) continue
      // старый транскрипт заведомо не про работающего агента: молчит — значит остановлен, а не «завис»
      const old = opts.now - st.mtimeMs > opts.aliveWindowMs
      if (old && !opts.keepEarlier) continue
      try {
        out.push(await this.readOne(f.full, f.workflow, st.mtimeMs + ':' + st.size, sessionId, sessionTitle, scan, old ? { ...opts, history: true } : opts))
      } catch {
        // транскрипт мог исчезнуть или быть недочитан — пропускаем молча
      }
    }

    const visible: AgentRow[] = []
    for (const a of out) {
      const shown = a.status === 'running' || a.status === 'stalled' || (opts.showFinished && opts.now - a.lastActivityAt <= opts.finishedWindowMs)
      if (shown) visible.push(a)
      else if (opts.keepEarlier) visible.push({ ...a, earlier: true })
    }
    // отработавшие раньше — в конце, свежие первыми
    visible.sort((a, b) => Number(!!a.earlier) - Number(!!b.earlier) || (a.earlier ? 0 : RANK[a.status] - RANK[b.status]) || b.lastActivityAt - a.lastActivityAt)
    return visible
  }

  private async readOne(
    filePath: string,
    workflow: string | undefined,
    sig: string,
    sessionId: string,
    sessionTitle: string,
    scan: ScanResult | undefined,
    opts: AgentIndexOptions,
  ): Promise<AgentRow> {
    const id = basename(filePath, '.jsonl').replace(/^agent-/, '')
    let c = this.cache.get(filePath)
    if (!c || c.sig !== sig) {
      const { head, tail } = await readHeadTail(filePath, HEAD_BYTES, TAIL_BYTES)
      const headLines = linesOf(head, false)
      const first = headLines.length ? parseLine(headLines[0]!) : undefined
      const firstMsg = first?.message as { content?: unknown } | undefined
      const facts = readTail(tail ? linesOf(tail, true) : headLines)
      const startedAt = first ? tsOf(first) : undefined
      if (!facts.lastActivityAt) facts.lastActivityAt = startedAt ?? 0
      c = {
        sig,
        facts,
        promptExcerpt: truncate(textFromContent(firstMsg?.content), 400) || undefined,
        startedAt,
        meta: c?.meta ?? (await readMeta(filePath)),
      }
      this.cache.set(filePath, c)
    }
    const { status, note } = statusOf(id, c.facts, scan, opts)
    const launch = scan?.launches.get(id)
    return {
      id,
      sessionId,
      sessionTitle,
      filePath,
      description: launch?.description ?? c.meta?.description,
      agentType: c.facts.agentType ?? c.meta?.agentType,
      model: launch?.model ?? c.facts.model ?? c.meta?.model,
      cwd: c.facts.cwd,
      startedAt: launch?.at ?? c.startedAt,
      lastActivityAt: c.facts.lastActivityAt,
      status,
      statusNote: note,
      currentTool: status === 'running' ? c.facts.currentTool : undefined,
      contextTokens: c.facts.contextTokens,
      promptExcerpt: c.promptExcerpt,
      lastText: c.facts.lastText,
      workflow,
    }
  }

  retain(keep: (filePath: string) => boolean): void {
    for (const k of this.cache.keys()) if (!keep(k)) this.cache.delete(k)
  }
}

async function readMeta(agentFile: string): Promise<Meta | undefined> {
  try {
    const raw = JSON.parse(await readFile(agentFile.replace(/\.jsonl$/, '.meta.json'), 'utf8')) as Rec
    return {
      agentType: typeof raw.agentType === 'string' ? raw.agentType : undefined,
      description: typeof raw.description === 'string' ? raw.description : undefined,
      model: typeof raw.model === 'string' ? raw.model : undefined,
    }
  } catch {
    return undefined
  }
}

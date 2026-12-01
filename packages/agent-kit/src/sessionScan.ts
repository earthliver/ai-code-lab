import { open, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { isDangerousPath } from '@efpat/shared/dangerousPath'
import { parseLine, textFromContent, tsOf, type Rec } from './jsonl'
import { isPlanPathAllowed } from './paths'
import { applyTaskRecord, emptyTaskState, markPlanMode, type TranscriptTaskState } from './taskTranscript'

export type Launch = { agentId: string; description?: string; model?: string; at?: number }
export type Notification = { agentId: string; status: string; summary?: string; at?: number }

export type ScanResult = {
  launches: Map<string, Launch>
  notifications: Map<string, Notification>
  planFilePath?: string
  planAt?: number
  /** абсолютные пути (нижний регистр, прямые слэши), которые Claude менял */
  touchedFiles: Set<string>
  /** команды Bash из лога — по ним видно, что проверка из плана прогонялась */
  commands: Set<string>
  /** последний cwd сессии: к нему приводятся относительные пути */
  cwd?: string
  /** список задач сессии, собранный из тех же записей */
  tasks: TranscriptTaskState
  /** размер прочитанного: по нему видно, менялся ли журнал */
  offset: number
}

/** Инструменты, меняющие файлы. Read сюда не входит: чтение — не работа. */
const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit'])
const MAX_TOUCHED = 5000
const MAX_COMMANDS = 3000
/** за один вызов читаем не больше — 200-мегабайтный журнал не поднимается в память целиком */
const READ_CHUNK = 8 * 1024 * 1024

type State = ScanResult & { pending: Buffer }

/**
 * Ворота перед разбором строки: одна регулярка проходит строку один раз, а строки бывают в сотни
 * килобайт (замер в расширении: 7 includes — 104 мс, 12 includes — 193 мс, регулярка — 69 мс
 * на 40 МБ лога). Подстрокой ловим только то, что не зависит от порядка ключей JSON.
 */
const MARKERS_RE =
  /async_launched|<task-notification>|planFilePath|"file_path"|"notebook_path"|"trackingPath"|"command"|TodoWrite|oldTodos|todo_reminder|TaskCreate|TaskUpdate|task_reminder|"taskId"|"task":\{|"permissionMode":"plan"/

const TASK_ID_RE = /<task-id>\s*([^<\s]+)\s*<\/task-id>/
const STATUS_RE = /<status>\s*([^<]*?)\s*<\/status>/
const SUMMARY_RE = /<summary>\s*([\s\S]*?)\s*<\/summary>/

function emptyState(): State {
  return {
    launches: new Map(),
    notifications: new Map(),
    touchedFiles: new Set(),
    commands: new Set(),
    tasks: emptyTaskState(),
    offset: 0,
    pending: Buffer.alloc(0),
  }
}

function normPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

/**
 * Дочитывает журнал сессии с того места, где остановились в прошлый раз, и собирает разом запуски
 * субагентов, уведомления об их завершении, путь к плану, улики выполнения и список задач:
 * второй проход по тому же многомегабайтному логу был бы вдвое дороже.
 *
 * Смещение двигается строго до последнего перевода строки, а необработанные байты хранятся
 * Buffer'ом: иначе многобайтный символ, разрезанный границей чтения, стал бы мусором.
 *
 * Перенесено из claude-agents-view (src/sessionScan.ts); добавлено чтение кусками.
 */
export class SessionScanner {
  private readonly states = new Map<string, State>()
  /** путь к плану берём только такой: из папок планов (панель) или хотя бы не сетевой (сверка с расширением, тесты) */
  private readonly planOk: (p: string) => boolean

  constructor(opts: { planDirs?: readonly string[] } = {}) {
    const dirs = opts.planDirs
    this.planOk = dirs ? (p) => isPlanPathAllowed(p, dirs) : (p) => !isDangerousPath(p)
  }

  async scan(filePath: string): Promise<ScanResult> {
    let state = this.states.get(filePath)
    if (!state) {
      state = emptyState()
      this.states.set(filePath, state)
    }
    let size: number
    try {
      size = (await stat(filePath)).size
    } catch {
      return state
    }
    if (size < state.offset) {
      // файл переписан целиком — начинаем заново
      state = emptyState()
      this.states.set(filePath, state)
    }
    if (size === state.offset) return state

    const fh = await open(filePath, 'r')
    try {
      while (state.offset < size) {
        const len = Math.min(READ_CHUNK, size - state.offset)
        const buf = Buffer.alloc(len)
        const { bytesRead } = await fh.read(buf, 0, len, state.offset)
        if (bytesRead <= 0) break
        state.offset += bytesRead
        const chunk = state.pending.length ? Buffer.concat([state.pending, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead)
        const lastNl = chunk.lastIndexOf(0x0a)
        if (lastNl < 0) {
          state.pending = Buffer.from(chunk)
          continue
        }
        state.pending = Buffer.from(chunk.subarray(lastNl + 1))
        const text = chunk.subarray(0, lastNl).toString('utf8')
        for (const line of text.split(/\r?\n/)) this.applyLine(state, line)
      }
    } finally {
      await fh.close()
    }
    return state
  }

  forget(filePath: string): void {
    this.states.delete(filePath)
  }

  /** держим состояние только для недавних файлов */
  retain(keep: Set<string>): void {
    for (const k of this.states.keys()) if (!keep.has(k)) this.states.delete(k)
  }

  /** Улики выполнения: какие файлы правились и какие команды прогонялись (только основная сессия). */
  private applyWork(state: State, rec: Rec): void {
    if (rec.isSidechain === true) return
    if (rec.type === 'file-history-delta' && typeof rec.trackingPath === 'string') {
      const base = state.cwd ?? ''
      const full = base ? resolve(base, rec.trackingPath) : rec.trackingPath
      if (state.touchedFiles.size < MAX_TOUCHED) state.touchedFiles.add(normPath(full))
      return
    }
    const content = (rec.message as { content?: unknown } | undefined)?.content
    if (!Array.isArray(content)) return
    for (const block of content) {
      if (!block || typeof block !== 'object') continue
      const b = block as { type?: string; name?: string; input?: Rec }
      if (b.type !== 'tool_use' || !b.name) continue
      const input = b.input ?? {}
      if (WRITE_TOOLS.has(b.name)) {
        const file = typeof input.file_path === 'string' ? input.file_path : input.notebook_path
        if (typeof file === 'string' && file && state.touchedFiles.size < MAX_TOUCHED) state.touchedFiles.add(normPath(file))
        continue
      }
      if (b.name === 'Bash' && typeof input.command === 'string' && state.commands.size < MAX_COMMANDS) {
        state.commands.add(input.command.toLowerCase().replace(/\s+/g, ' ').trim())
      }
    }
  }

  private applyLine(state: State, line: string): void {
    if (!line.startsWith('{') || !MARKERS_RE.test(line)) return
    const wantsLaunch = line.includes('async_launched')
    const wantsNotify = line.includes('<task-notification>')
    const wantsPlan = line.includes('planFilePath')
    const wantsWork =
      line.includes('"file_path"') || line.includes('"notebook_path"') || line.includes('"trackingPath"') || line.includes('"command"')
    // Список задач: обе семьи инструментов плюс их снимки-напоминания. Ответ на TaskCreate имени
    // инструмента не несёт — его ловим по форме результата, не дотягиваясь до `id` (порядок ключей
    // не фиксирован: ровно на этом фильтр однажды и потерял все создания).
    const wantsTasks =
      line.includes('TodoWrite') ||
      line.includes('oldTodos') ||
      line.includes('todo_reminder') ||
      line.includes('TaskCreate') ||
      line.includes('TaskUpdate') ||
      line.includes('task_reminder') ||
      line.includes('"taskId"') ||
      line.includes('"task":{')
    // режим планирования нужен только для фазы сессии — ловим ровно его
    const wantsPlanMode = line.includes('"permissionMode":"plan"')
    if (!wantsLaunch && !wantsNotify && !wantsPlan && !wantsWork && !wantsTasks && !wantsPlanMode) return
    const rec = parseLine(line)
    if (!rec) return
    const at = tsOf(rec)
    if (typeof rec.cwd === 'string' && rec.cwd) state.cwd = rec.cwd
    if (wantsWork) this.applyWork(state, rec)
    if (wantsTasks) applyTaskRecord(state.tasks, rec, at)
    if (wantsPlanMode) markPlanMode(state.tasks, rec, at)

    if (wantsLaunch) {
      const res = rec.toolUseResult as Rec | undefined
      const agentId = res && typeof res.agentId === 'string' ? res.agentId : undefined
      if (agentId) {
        state.launches.set(agentId, {
          agentId,
          description: typeof res?.description === 'string' ? res.description : undefined,
          model: typeof res?.resolvedModel === 'string' ? res.resolvedModel : undefined,
          at,
        })
      }
    }

    if (wantsNotify) {
      for (const text of notificationTexts(rec)) {
        const id = TASK_ID_RE.exec(text)?.[1]
        if (!id) continue
        state.notifications.set(id, {
          agentId: id,
          status: (STATUS_RE.exec(text)?.[1] ?? 'completed').toLowerCase(),
          summary: SUMMARY_RE.exec(text)?.[1],
          at,
        })
      }
    }

    if (wantsPlan) {
      // чужой путь не перебивает настоящий план и не двигает фазу
      const found = planPathOf(rec, this.planOk)
      if (found) {
        state.planFilePath = found
        state.planAt = at
      }
    }
  }
}

/**
 * Путь к плану встречается в четырёх местах, и полагаться только на ExitPlanMode нельзя: сессия
 * могла войти в режим планирования и ещё не выйти, а возобновлённой сессии план приезжает
 * вложением plan_file_reference. Побеждает последнее по времени вхождение. Путь из вложения пишет Claude Code, из
 * tool_use — модель (его может подложить prompt injection), поэтому оба проходят `ok`.
 */
function planPathOf(rec: Rec, ok: (p: string) => boolean): string | undefined {
  const att = rec.attachment as Rec | undefined
  if (att && att.isSubAgent !== true) {
    const type = att.type
    if (type === 'plan_mode' || type === 'plan_mode_exit' || type === 'plan_file_reference') {
      const p = att.planFilePath
      if (typeof p === 'string' && p.trim() && ok(p)) return p
    }
  }
  if (rec.isSidechain === true) return undefined
  const content = (rec.message as { content?: unknown } | undefined)?.content
  if (!Array.isArray(content)) return undefined
  let found: string | undefined
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    const b = block as { type?: string; input?: Rec }
    const p = b.type === 'tool_use' ? b.input?.planFilePath : undefined
    if (typeof p === 'string' && p.trim() && ok(p)) found = p
  }
  return found
}

/** Уведомление приходит то отдельной записью очереди, то текстом внутри сообщения. */
function notificationTexts(rec: Rec): string[] {
  const out: string[] = []
  if (typeof rec.content === 'string') out.push(rec.content)
  const fromMsg = textFromContent((rec.message as { content?: unknown } | undefined)?.content)
  if (fromMsg) out.push(fromMsg)
  return out.filter((t) => t.includes('<task-notification>'))
}

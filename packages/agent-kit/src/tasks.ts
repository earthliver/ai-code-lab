import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { SessionPhase, TaskBoard, TaskFlagState, TaskItem, TaskProgress, TaskStatus } from '@efpat/shared/agentkit'
import type { ClaudeDirs } from './paths'
import { tasksOfState, type TranscriptTaskState } from './taskTranscript'

/*
 * Задачи сессии: файлы на диске, слияние с журналом, фаза и флаг.
 * Перенесено из claude-agents-view (src/taskDisk.ts, taskBoard.ts, taskFlag.ts).
 */

// ---------------------------------------------------------------------------
// Файлы задач семьи Task*: ~/.claude/tasks/<sessionId>/<n>.json
//
// Их пишет и удаляет чужой процесс, поэтому ни одна ошибка не выходит наружу: недописанный JSON,
// исчезнувший файл и папка без прав — обычное дело. Что удалось прочитать, то и показываем.

export type DiskTasks = {
  dirPath: string
  tasks: TaskItem[]
  /** следующий свободный id; есть не во всех версиях (в 2.1.198 его не было) */
  highwatermark?: number
  /** хотя бы один файл дочитать не удалось — картина неполная */
  stale: boolean
}

const FILE_RE = /^(\d+)\.json$/
const RETRY_MS = 60
const MAX_FILES = 500

function diskStatus(value: unknown): TaskStatus {
  return value === 'in_progress' || value === 'completed' ? value : 'pending'
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function strList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
}

function toTask(raw: unknown, filePath: string): TaskItem | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const t = raw as Record<string, unknown>
  const id = str(t.id)
  const subject = str(t.subject)
  if (!id || !subject) return undefined
  return {
    id,
    subject,
    description: str(t.description),
    activeForm: str(t.activeForm),
    owner: str(t.owner),
    status: diskStatus(t.status),
    blocks: strList(t.blocks),
    blockedBy: strList(t.blockedBy),
    origin: 'disk',
    filePath,
  }
}

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

export class TaskDiskReader {
  /** файл читается заново, только если сменились время правки или размер */
  private readonly cache = new Map<string, { sig: string; task: TaskItem }>()

  async read(dir: string): Promise<DiskTasks | undefined> {
    let names: string[]
    try {
      names = await readdir(dir)
    } catch {
      return undefined
    }
    const highwatermark = await this.readHighwatermark(dir)
    const files = names
      .map((name) => ({ name, m: FILE_RE.exec(name) }))
      .filter((x): x is { name: string; m: RegExpExecArray } => x.m !== null)
      .sort((a, b) => Number(a.m[1]) - Number(b.m[1]))
      .slice(0, MAX_FILES)
    const tasks: TaskItem[] = []
    let stale = false
    for (const { name } of files) {
      const full = join(dir, name)
      const task = await this.readOne(full)
      if (task) tasks.push(task)
      // файл на месте, но не читается — значит его как раз переписывают
      else if (!(await this.gone(full))) stale = true
    }
    return { dirPath: dir, tasks, highwatermark, stale }
  }

  private async readHighwatermark(dir: string): Promise<number | undefined> {
    try {
      const n = Number.parseInt((await readFile(join(dir, '.highwatermark'), 'utf8')).trim(), 10)
      return Number.isFinite(n) ? n : undefined
    } catch {
      return undefined
    }
  }

  private async readOne(filePath: string): Promise<TaskItem | undefined> {
    const parsed = await this.tryParse(filePath)
    if (parsed) return parsed
    // запись файла не атомарна: между открытием и сбросом буфера JSON неполон
    await delay(RETRY_MS)
    const second = await this.tryParse(filePath)
    if (second) return second
    // пока не дочитался — показываем последнюю целую версию, а не пустоту
    return this.cache.get(filePath)?.task
  }

  private async tryParse(filePath: string): Promise<TaskItem | undefined> {
    try {
      const st = await stat(filePath)
      const sig = st.mtimeMs + ':' + st.size
      const hit = this.cache.get(filePath)
      if (hit && hit.sig === sig) return hit.task
      const task = toTask(JSON.parse(await readFile(filePath, 'utf8')), filePath)
      if (!task) return undefined
      this.cache.set(filePath, { sig, task })
      return task
    } catch {
      return undefined
    }
  }

  private async gone(filePath: string): Promise<boolean> {
    try {
      await stat(filePath)
      return false
    } catch {
      this.cache.delete(filePath)
      return true
    }
  }
}

// ---------------------------------------------------------------------------
// Доска задач из двух источников.
//
// Диск авторитетен по статусу, пока файлы есть: их пишет сам Claude Code. Но файлы эфемерны —
// в версиях после 2.1.205 они убираются, и от сессии остаются только `.lock` и `.highwatermark`.
// Поэтому база — журнал, а диск ложится поверх; по highwatermark видно, что файл был и его убрали.

export function mergeBoards(sessionId: string, disk: DiskTasks | undefined, transcript: TranscriptTaskState, live: boolean): TaskBoard | undefined {
  const fromLog = tasksOfState(transcript)
  const fromDisk = disk?.tasks ?? []
  if (!fromLog.length && !fromDisk.length) return undefined
  const updatedAt = transcript.updatedAt ?? 0
  const family = transcript.family ?? (fromDisk.length ? 'tasks' : 'todo')

  if (!fromDisk.length) {
    return {
      sessionId,
      family,
      source: 'transcript',
      tasks: fromLog,
      deleted: [...transcript.deleted.values()],
      dirPath: disk?.dirPath,
      highwatermark: disk?.highwatermark,
      stale: disk?.stale ?? false,
      updatedAt,
    }
  }

  const byId = new Map(fromLog.map((t) => [t.id, t]))
  const tasks: TaskItem[] = fromDisk.map((t) => {
    const log = byId.get(t.id)
    return log ? { ...t, createdAt: log.createdAt, startedAt: log.startedAt, completedAt: log.completedAt, origin: 'both' } : t
  })
  const onDisk = new Set(fromDisk.map((t) => t.id))
  const hw = disk?.highwatermark
  for (const t of fromLog) {
    if (onDisk.has(t.id)) continue
    // файла нет: у живой сессии задачу удалили, у завершённой — файлы вымели все разом
    if (live && hw !== undefined && Number(t.id) < hw) continue
    tasks.push(t)
  }
  return {
    sessionId,
    family,
    source: fromLog.length ? 'merged' : 'disk',
    tasks,
    deleted: [...transcript.deleted.values()],
    dirPath: disk?.dirPath,
    highwatermark: hw,
    stale: disk?.stale ?? false,
    updatedAt,
  }
}

const RANK: Record<string, number> = { in_progress: 0, pending: 1, completed: 2 }

/** В работе — наверх, сделанное — вниз; внутри группы порядок как у модели. */
export function sortTasks(tasks: TaskItem[]): TaskItem[] {
  return tasks
    .map((task, i) => ({ task, i }))
    .sort((a, b) => (RANK[a.task.status] ?? 1) - (RANK[b.task.status] ?? 1) || a.i - b.i)
    .map((x) => x.task)
}

export function progressOfBoard(board: TaskBoard | undefined | null): TaskProgress {
  if (!board) return { done: 0, total: 0, inProgress: [], blocked: 0 }
  const done = board.tasks.filter((t) => t.status === 'completed').length
  const open = new Set(board.tasks.filter((t) => t.status !== 'completed').map((t) => t.id))
  return {
    done,
    total: board.tasks.length,
    inProgress: board.tasks.filter((t) => t.status === 'in_progress'),
    blocked: board.tasks.filter((t) => t.status !== 'completed' && t.blockedBy.some((id) => open.has(id))).length,
  }
}

/**
 * Чем занята сессия. Сигналов ровно два: режим планирования (permissionMode или вложения плана)
 * и состояние задач.
 */
export function phaseOf(
  board: TaskBoard | undefined | null,
  transcript: TranscriptTaskState | undefined,
  planAt: number | undefined,
  runningAgents: boolean,
): SessionPhase {
  const planning = Math.max(transcript?.planModeAt ?? 0, planAt ?? 0)
  const work = transcript?.updatedAt ?? 0
  if (planning && planning > work) return 'planning'
  const progress = progressOfBoard(board)
  if (progress.inProgress.length || runningAgents) return 'working'
  if (progress.total && progress.done === progress.total) return 'done'
  return 'idle'
}

// ---------------------------------------------------------------------------
// Флаг списка задач. В Claude Code список выключен для новых моделей и включается переменной
// в блоке env настроек. Нужен, чтобы пустая панель объясняла себя, а не выглядела поломкой.

export const TASK_FLAG = 'CLAUDE_CODE_ENABLE_TODO_TOOLS'

const TRUTHY = new Set(['1', 'true', 'yes', 'on'])

async function envOf(filePath: string): Promise<Record<string, unknown> | undefined> {
  try {
    const raw = JSON.parse(await readFile(filePath, 'utf8')) as Record<string, unknown>
    const env = raw.env
    return env && typeof env === 'object' ? (env as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

/** Настройки правит пользователь, поэтому битый JSON — обычное дело, не ошибка. */
export async function readTaskFlag(dirs: ClaudeDirs): Promise<TaskFlagState> {
  for (const file of [dirs.settings, dirs.localSettings]) {
    const value = (await envOf(file))?.[TASK_FLAG]
    if (typeof value === 'string' && TRUTHY.has(value.trim().toLowerCase())) return { enabled: true, where: file }
    if (value === true) return { enabled: true, where: file }
  }
  return { enabled: false }
}

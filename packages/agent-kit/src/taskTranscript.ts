import type { TaskFamily, TaskItem, TaskStatus } from '@efpat/shared/agentkit'
import type { Rec } from './jsonl'

/**
 * Состояние списка задач, восстановленное из журнала сессии.
 *
 * Зачем журнал, если у задач бывают файлы на диске: включённый TodoWrite не пишет на диск ничего
 * (ни ~/.claude/todos, ни ~/.claude/tasks/<sessionId>), а у семьи Task* файлы после сессии
 * убираются. Журнал — единственный источник, который есть всегда.
 *
 * Перенесено из claude-agents-view (src/taskTranscript.ts) без изменений логики.
 */
export type TranscriptTaskState = {
  family?: TaskFamily
  /** порядок вставки — это порядок, в котором список ведёт сама модель */
  tasks: Map<string, TaskItem>
  deleted: Map<string, TaskItem>
  /** вызов TaskCreate ждёт результата: id задачи приходит только в нём */
  pendingCreates: Map<string, { input: Rec; at?: number }>
  pendingUpdates: Map<string, { input: Rec; at?: number }>
  /** когда список последний раз менялся — по нему же считается фаза сессии */
  updatedAt?: number
  /** последняя запись с permissionMode = plan: сессия планировала */
  planModeAt?: number
}

const MAX_TASKS = 500
const MAX_PENDING = 50

export function emptyTaskState(): TranscriptTaskState {
  return { tasks: new Map(), deleted: new Map(), pendingCreates: new Map(), pendingUpdates: new Map() }
}

export function normalizeSubject(s: string): string {
  return s.replace(/\s+/g, ' ').trim().toLowerCase()
}

/** У TodoWrite нет идентификаторов, поэтому ключ — сам текст пункта. */
function todoKey(content: string): string {
  return 'todo:' + normalizeSubject(content)
}

function statusOf(value: unknown): TaskStatus | undefined {
  return value === 'pending' || value === 'in_progress' || value === 'completed' ? value : undefined
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function strList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
}

/**
 * Метки времени переносятся со старой версии задачи: снимок приходит целиком и про историю
 * не знает, а «начата в 12:04» — самое полезное, что есть.
 */
function carryTimes(next: TaskItem, prev: TaskItem | undefined, at?: number): TaskItem {
  next.createdAt = prev?.createdAt ?? at
  next.startedAt = prev?.startedAt
  next.completedAt = prev?.completedAt
  if (next.status === 'in_progress' && !next.startedAt) next.startedAt = at
  if (next.status === 'completed') {
    if (!next.completedAt) next.completedAt = at
    if (!next.startedAt) next.startedAt = prev?.startedAt ?? at
  } else {
    // задачу вернули в работу — отметка о завершении больше не верна
    next.completedAt = undefined
  }
  return next
}

/** Снимок списка TodoWrite: заменяет набор целиком, порядок берётся из снимка. */
function applyTodoSnapshot(state: TranscriptTaskState, todos: unknown, at?: number): void {
  if (!Array.isArray(todos)) return
  const prev = state.tasks
  const next = new Map<string, TaskItem>()
  for (const raw of todos.slice(0, MAX_TASKS)) {
    if (!raw || typeof raw !== 'object') continue
    const t = raw as Rec
    const content = str(t.content)
    if (!content) continue
    const key = todoKey(content)
    const item: TaskItem = {
      id: key,
      subject: content,
      activeForm: str(t.activeForm),
      status: statusOf(t.status) ?? 'pending',
      blocks: [],
      blockedBy: [],
      origin: 'transcript',
    }
    next.set(key, carryTimes(item, prev.get(key), at))
  }
  state.family = 'todo'
  state.tasks = next
  state.updatedAt = at ?? state.updatedAt
}

/** Снимок списка семьи Task* (вложение task_reminder) — тоже замена целиком. */
function applyTaskSnapshot(state: TranscriptTaskState, list: unknown, at?: number): void {
  if (!Array.isArray(list)) return
  const prev = state.tasks
  const next = new Map<string, TaskItem>()
  for (const raw of list.slice(0, MAX_TASKS)) {
    if (!raw || typeof raw !== 'object') continue
    const t = raw as Rec
    const id = str(t.id)
    const subject = str(t.subject)
    if (!id || !subject) continue
    const item: TaskItem = {
      id,
      subject,
      description: str(t.description),
      activeForm: str(t.activeForm),
      owner: str(t.owner),
      status: statusOf(t.status) ?? 'pending',
      blocks: strList(t.blocks),
      blockedBy: strList(t.blockedBy),
      origin: 'transcript',
    }
    next.set(id, carryTimes(item, prev.get(id), at))
  }
  state.family = 'tasks'
  state.tasks = next
  state.updatedAt = at ?? state.updatedAt
}

function createTask(state: TranscriptTaskState, id: string, input: Rec, at?: number): void {
  const subject = str(input.subject)
  if (!subject || state.tasks.size >= MAX_TASKS) return
  state.family = 'tasks'
  state.tasks.set(id, {
    id,
    subject,
    description: str(input.description),
    activeForm: str(input.activeForm),
    status: 'pending',
    blocks: [],
    blockedBy: [],
    createdAt: at,
    origin: 'transcript',
  })
  state.updatedAt = at ?? state.updatedAt
}

function updateTask(state: TranscriptTaskState, input: Rec, at?: number): void {
  const id = str(input.taskId)
  if (!id) return
  const prev = state.tasks.get(id)
  if (!prev) return
  // удаление приходит статусом, которого нет в обычном перечне
  if (input.status === 'deleted') {
    state.tasks.delete(id)
    state.deleted.set(id, prev)
    state.updatedAt = at ?? state.updatedAt
    return
  }
  const next: TaskItem = {
    ...prev,
    subject: str(input.subject) ?? prev.subject,
    description: str(input.description) ?? prev.description,
    activeForm: str(input.activeForm) ?? prev.activeForm,
    owner: str(input.owner) ?? prev.owner,
    status: statusOf(input.status) ?? prev.status,
  }
  state.tasks.set(id, carryTimes(next, prev, at))
  state.updatedAt = at ?? state.updatedAt
}

function rememberPending(map: Map<string, { input: Rec; at?: number }>, id: string, input: Rec, at?: number): void {
  // результат может не прийти (сессию прервали) — держим только последние вызовы
  if (map.size >= MAX_PENDING) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
  map.set(id, { input, at })
}

/**
 * Одна запись журнала. Вызывается из инкрементального сканера: чистая свёртка без чтения файлов.
 * Субагенты пропускаются: у них свой список, а доска показывает основную сессию.
 */
export function applyTaskRecord(state: TranscriptTaskState, rec: Rec, at?: number): void {
  if (rec.isSidechain === true) return

  const att = rec.attachment as Rec | undefined
  if (att && att.isSubAgent !== true) {
    // пустое напоминание приходит и до создания списка — им нельзя стирать доску
    if (att.type === 'todo_reminder' && Array.isArray(att.content) && att.content.length) {
      applyTodoSnapshot(state, att.content, at)
      return
    }
    if (att.type === 'task_reminder' && Array.isArray(att.content) && att.content.length) {
      applyTaskSnapshot(state, att.content, at)
      return
    }
  }

  const content = (rec.message as { content?: unknown } | undefined)?.content
  if (!Array.isArray(content)) return
  const result = rec.toolUseResult as Rec | undefined

  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    const b = block as { type?: string; id?: string; name?: string; input?: Rec; tool_use_id?: string }

    if (b.type === 'tool_use' && b.input) {
      if (b.name === 'TodoWrite') applyTodoSnapshot(state, b.input.todos, at)
      else if (b.name === 'TaskCreate' && b.id) rememberPending(state.pendingCreates, b.id, b.input, at)
      else if (b.name === 'TaskUpdate' && b.id) rememberPending(state.pendingUpdates, b.id, b.input, at)
      continue
    }

    if (b.type !== 'tool_result' || !b.tool_use_id || !result) continue
    // создание берём из итога: id задачи есть только в результате; отклонённое обновление не показываем
    const create = state.pendingCreates.get(b.tool_use_id)
    if (create) {
      state.pendingCreates.delete(b.tool_use_id)
      const id = str((result.task as Rec | undefined)?.id)
      if (id) createTask(state, id, create.input, create.at ?? at)
      continue
    }
    const update = state.pendingUpdates.get(b.tool_use_id)
    if (update) {
      state.pendingUpdates.delete(b.tool_use_id)
      if (result.success !== false) updateTask(state, update.input, update.at ?? at)
      continue
    }
    if (Array.isArray(result.newTodos)) applyTodoSnapshot(state, result.newTodos, at)
  }
}

/** Запись говорит, что сессия в режиме планирования. */
export function markPlanMode(state: TranscriptTaskState, rec: Rec, at?: number): void {
  if (rec.isSidechain === true || rec.permissionMode !== 'plan') return
  state.planModeAt = at ?? state.planModeAt
}

export function tasksOfState(state: TranscriptTaskState): TaskItem[] {
  return [...state.tasks.values()]
}

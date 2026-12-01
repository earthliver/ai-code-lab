/**
 * Данные панели «Агент» и каталога скилов: то, что считает history-процесс (пакет agent-kit)
 * и рисует окно. Только сериализуемые типы — без Map и Set.
 *
 * Логика перенесена из своих расширений VS Code: claude-agents-view (субагенты, задачи, план
 * с уликами) и claude-skills-statusbar (скилы и проверка frontmatter).
 */
import { t } from './i18n'

/**
 * running  — в транскрипте есть незакрытый инструмент, файл свежий
 * idle     — агент дописал текстовый ответ и ждёт (его можно продолжить SendMessage)
 * finished — родительская сессия получила <task-notification> со status=completed
 * failed   — то же, но статус не completed
 * stalled  — записей нет дольше заданного числа минут
 * stopped  — то же в закрытой сессии из истории: агент остановился без итога, «завис» тут неверно
 */
export type AgentStatus = 'running' | 'idle' | 'finished' | 'failed' | 'stalled' | 'stopped'

export interface AgentRow {
  id: string
  sessionId: string
  sessionTitle: string
  filePath: string
  description?: string
  agentType?: string
  model?: string
  cwd?: string
  startedAt?: number
  lastActivityAt: number
  status: AgentStatus
  statusNote?: string
  currentTool?: string
  contextTokens: number
  promptExcerpt?: string
  lastText?: string
  /** агент запущен Workflow: имя папки wf_* */
  workflow?: string
  /** отработал раньше окна завершённых: панель показывает его в свёрнутом списке */
  earlier?: boolean
}

export type TaskStatus = 'pending' | 'in_progress' | 'completed'
export type TaskFamily = 'tasks' | 'todo'
export type TaskOrigin = 'disk' | 'transcript' | 'both'

export interface TaskItem {
  /** `1` у семьи Task*, `todo:<текст>` у TodoWrite: там идентификаторов нет */
  id: string
  subject: string
  description?: string
  /** «Делаю то-то» — показывается, пока задача в работе */
  activeForm?: string
  owner?: string
  status: TaskStatus
  blocks: string[]
  blockedBy: string[]
  createdAt?: number
  startedAt?: number
  completedAt?: number
  origin: TaskOrigin
  /** файл задачи, если она есть на диске */
  filePath?: string
}

export interface TaskBoard {
  sessionId: string
  family: TaskFamily
  source: 'disk' | 'transcript' | 'merged'
  tasks: TaskItem[]
  /** удалённые через TaskUpdate — только для диагностики */
  deleted: TaskItem[]
  dirPath?: string
  /** следующий свободный id из `.highwatermark`: по нему видно, что файлы убраны */
  highwatermark?: number
  /** хотя бы один файл не дочитался — картина неполная */
  stale: boolean
  updatedAt: number
}

export interface TaskProgress {
  done: number
  total: number
  inProgress: TaskItem[]
  blocked: number
}

/** Чем сессия занята. «Проверка» в журнале не видна — её не выдумываем. */
export type SessionPhase = 'planning' | 'working' | 'done' | 'idle'

export const PHASE_TEXT: Record<SessionPhase, string> = {
  planning: t('планирование'),
  working: t('в работе'),
  done: t('всё сделано'),
  idle: t('простой'),
}

export const AGENT_STATUS_TEXT: Record<AgentStatus, string> = {
  running: t('работает'),
  idle: t('ждёт продолжения'),
  finished: t('завершён'),
  failed: t('ошибка'),
  stalled: t('завис'),
  stopped: t('остановлен без итога'),
}

/** Включены ли в Claude Code инструменты списка задач (env CLAUDE_CODE_ENABLE_TODO_TOOLS). */
export interface TaskFlagState {
  enabled: boolean
  where?: string
}

/** checked/unchecked — только явные решения пользователя, всё прочее решает улика. */
export type ItemState = 'auto-done' | 'auto-open' | 'manual-done' | 'manual-open'

export interface PlanEvidenceView {
  hits: { text: string; detail: string }[]
  /** файлы из пункта, которых улика не подтвердила */
  missing: string[]
  tokens: number
  reason?: string
}

export interface PlanNodeView {
  key: string
  text: string
  /** строка в файле плана, с нуля */
  line: number
  isGroup: boolean
  /** у пункта */
  state?: ItemState
  /** у пункта: что показывает улика — щелчок туда же ручную отметку не создаёт */
  auto?: boolean
  /** у группы: сколько пунктов внутри сделано / всего (0 — отмечать нечего) */
  done?: number
  total?: number
  /** короткая подпись справа: «авто · src/x.ts», «вручную», «частично 1/3» */
  describe?: string
  evidence?: PlanEvidenceView
  children: PlanNodeView[]
}

export interface PlanView {
  filePath: string
  title: string
  mtimeMs: number
  /** план этой сессии (а не просто самый свежий файл) */
  fromSession: boolean
  progress: { done: number; total: number; auto: number; manual: number }
  items: PlanNodeView[]
  /** файл отметок, который ведёт сама сессия (<план>.progress.json) */
  progressFile?: string
  hasOverrides: boolean
}

export interface ContextView {
  model?: string
  usedTokens: number
  windowTokens: number
  /** окно угадано по имени модели */
  estimated: boolean
  percent: number
  at?: number
}

export interface AgentPanelData {
  sessionId: string
  title?: string
  file: string | null
  cwd?: string
  /** журнал менялся за последние 2 минуты */
  live: boolean
  phase: SessionPhase
  agents: AgentRow[]
  board: TaskBoard | null
  plan: PlanView | null
  context: ContextView | null
  flag: TaskFlagState
  /** почему пусто, если пусто */
  note?: string
  updatedAt: number
}

export interface AgentPanelRequest {
  sessionId: string
  /** журнал, если известен (иначе ищется по папкам проектов) */
  file?: string
  title?: string
  /** папки рабочей области — корни для путей из плана */
  folders?: string[]
  /** «все активные»: субагенты всех свежих сессий, а не только этой */
  scope?: 'session' | 'all'
  /** старая сессия из истории: показывать всех субагентов, без окна «живых» */
  history?: boolean
  stalledMinutes?: number
  finishedWindowMinutes?: number
  autoCheck?: boolean
}

export interface AgentsAllRequest {
  stalledMinutes?: number
  finishedWindowMinutes?: number
}

export interface PlanCheckRequest {
  planPath: string
  /** value не задан — снять ручную отметку (решает улика) */
  changes: { key: string; value?: 'done' | 'open' }[]
  /** сбросить все ручные отметки плана */
  reset?: boolean
}

// ---------------------------------------------------------------------------
// Скилы

export type SkillSource = 'user' | 'project' | 'claudeai' | 'plugin' | 'builtin'

/** Порядок ключей = порядок групп в списке. */
export const SKILL_SOURCES: Record<SkillSource, { title: string; hint: string }> = {
  user: { title: t('Свои'), hint: '~/.claude/skills' },
  project: { title: t('Проекта'), hint: t('.claude/skills в открытой папке') },
  claudeai: { title: t('Из claude.ai'), hint: t('синхронизированы с аккаунта, вызываются с префиксом anthropic-skills:') },
  plugin: { title: t('Плагины'), hint: t('из установленных плагинов, список — по журналу сессии') },
  builtin: { title: t('Встроенные в Claude Code'), hint: t('зашиты в сам Claude Code, на диске их нет, список — по журналу сессии') },
}

export interface SkillInfo {
  name: string
  source: SkillSource
  description: string
  file: string | null
  /** disable-model-invocation: true — только командой /имя */
  manualOnly: boolean
  /** user-invocable: false — в меню / его нет */
  modelOnly: boolean
  problems: string[]
  notes: string[]
  /** что видит Claude, если это не авторское описание */
  seenDescription: string | null
  /** seenDescription — догадка (журнала нет), а не запись из журнала */
  seenGuessed: boolean
  /** есть ли в листинге последней сессии; null — журнала нет */
  inSession: boolean | null
  origin?: string
}

export type SkillCounts = Record<SkillSource | 'count' | 'problems', number>

export interface SkillsSnapshot {
  skills: SkillInfo[]
  counts: SkillCounts
  folders: string[]
  userRoot: string
  session: { file: string; at: string | null; version: string | null; size: number } | null
  builtinIncluded: boolean
}

export interface SkillsRequest {
  folders?: string[]
  includeBuiltin?: boolean
}

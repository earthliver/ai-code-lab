import type { TranscriptItem } from './agent/transcript'

/**
 * Контракт утилиты history с окном: поиск по истории, списки сессий, транскрипты.
 * Только типы — реализация в packages/history (node:sqlite), окну она недоступна.
 */

export type Leaf =
  | { t: 'word'; v: string }
  | { t: 'phrase'; v: string }
  | { t: 'prefix'; v: string }
  | { t: 'sub'; v: string }
  | { t: 'cmd'; v: string }

export interface Snippet {
  text: string
  /** диапазоны подсветки [начало, конец) в text */
  ranges: [number, number][]
  /** текст обрезан слева / справа */
  pre: boolean
  post: boolean
}

export interface SessionMeta {
  key: string
  nativeId: string | null
  source: 'claude' | 'history' | 'plan' | string
  historyOnly: boolean
  project: string | null
  cwd: string | null
  title: string
  aiTitle: string | null
  firstPrompt: string | null
  startedAt: number | null
  updatedAt: number | null
  version: string | null
  entrypoint: string | null
  branch: string | null
  models: string[]
  nPrompts: number
  nAnswers: number
  nTools: number
  nSubagents: number
  nErrors: number
  nInterrupts: number
  nCompactions: number
  tokensIn: number
  tokensOut: number
  tokensCacheRead: number
  tokensCacheWrite: number
  costUsd: number | null
  prUrl: string | null
  planPath: string | null
  sizeBytes: number
  indexed: boolean
  /** чей вход: claude-main — основная папка Claude, иначе id доп. аккаунта Claude или аккаунта чата приложения */
  account?: string | null
  starred: boolean
  tags: string[]
  note: string | null
  renamed: boolean
}

export interface ProjectInfo {
  project: string
  sessions: number
  updatedAt: number
}

export interface FeedItem {
  id: number
  session: string
  uuid: string
  kind: string
  ts: number
  text: string
  project: string | null
  title: string
}

export interface SubagentRow {
  agentId: string
  toolUseId: string | null
  agentType: string | null
  description: string | null
  model: string | null
  workflow: string | null
  status: string | null
  summary: string | null
  startedAt: number | null
  endedAt: number | null
  hasTranscript: boolean
}

export type SearchScope = 'all' | 'prompts' | 'answers' | 'tools' | 'commands' | 'plans'

export interface SearchRequest {
  query: string
  scope?: SearchScope
  sort?: 'rel' | 'new' | 'old'
  /** только целые слова: без префиксов и морфологии */
  wholeWords?: boolean
  /** морфология (основы слов) — по умолчанию включена */
  morphology?: boolean
  /** сколько групп-сессий вернуть */
  limit?: number
  hitsPerSession?: number
  /** запомнить запрос в истории поиска */
  remember?: boolean
}

export interface SearchHit {
  id: number
  uuid: string
  block: number
  kind: string
  ts: number
  tool: string | null
  model: string | null
  agentId: string
  flags: number
  score: number
  snippet: Snippet
}

export interface SearchGroup {
  session: SessionMeta
  score: number
  matches: number
  hits: SearchHit[]
}

export interface Facet {
  value: string
  count: number
}

export interface SearchResult {
  total: number
  sessions: number
  /** совпадений больше, чем просмотрено для групп и фасетов */
  capped: boolean
  groups: SearchGroup[]
  facets: { kind: Facet[]; project: Facet[]; tool: Facet[]; model: Facet[]; month: Facet[] }
  ms: number
  errors: string[]
  leaves: Leaf[]
}

export interface Anchor {
  msgId: number
  uuid: string
  block: number
  kind: string
  ts: number
  /** у запросов: запись перед ним — точка форка «с этого запроса» */
  parent?: string | null
  truncated?: boolean
}

export interface TranscriptView {
  session: string
  agentId: string
  items: TranscriptItem[]
  /** id элемента → сообщение индекса */
  anchors: Record<string, Anchor>
  /** uuid записи → id элемента (переход к совпадению поиска) */
  byUuid: Record<string, string>
  rows: number
  /** «uuid:block» звёздных сообщений */
  starred?: string[]
  /** модель последнего ответа (значок вкладки) */
  lastModel?: string
}

export interface IndexProgress {
  phase: 'idle' | 'quick' | 'full' | 'update'
  filesTotal: number
  filesDone: number
  msgs: number
  dupSkipped: number
  badLines: number
  startedAt: number
  finishedAt?: number
  lastError?: string
}

export interface IndexStatus extends IndexProgress {
  sessions: number
  dbBytes: number
  claudeDir: string
}

export interface LiveSession {
  pid: number
  key: string
  sessionId: string
  cwd: string | null
  name: string | null
  status: string | null
  entrypoint: string | null
  updatedAt: number | null
}

export interface SavedSearch {
  id: number
  name: string
  query: string
  scope: string | null
  createdAt: number
}

export interface SessionDetails {
  meta: SessionMeta | null
  subagents: SubagentRow[]
  files: { path: string; tools: string; ts: number }[]
  live: LiveSession | null
}

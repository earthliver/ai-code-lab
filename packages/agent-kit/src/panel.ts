import { readdir, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { AgentPanelData, AgentPanelRequest, AgentRow, AgentsAllRequest, ContextView, TaskFlagState } from '@efpat/shared/agentkit'
import { isBlockedPath } from '@efpat/shared/dangerousPath'
import { t } from '@efpat/shared/i18n'
import { AgentReader, type AgentIndexOptions } from './agentIndex'
import { readSessionContext } from './context'
import { EvidenceResolver, resolvePlan, type EvidenceMap } from './evidence'
import { claudeDirs, planDirsFor, subagentsDirFor, taskDirFor, type ClaudeDirs } from './paths'
import { readPlan } from './plan'
import { planToView, type Overrides } from './planState'
import { loadProgress } from './progress'
import { SessionScanner, type ScanResult } from './sessionScan'
import { mergeBoards, phaseOf, readTaskFlag, TaskDiskReader, TASK_FLAG } from './tasks'
import type { ProgressFile } from './types'

/** журнал менялся недавно — сессия живая (для слияния задач с диском) */
const LIVE_WINDOW_MS = 2 * 60 * 1000
/** у живой сессии транскрипты субагентов старше суток не смотрим */
const ALIVE_WINDOW_MS = 24 * 60 * 60 * 1000
const ALL_SCOPE_WINDOW_MS = 24 * 60 * 60 * 1000
const ALL_SCOPE_MAX_SESSIONS = 20
/** улики пересчитываются по времени: файлы на диске меняются без записи в журнал */
const EVIDENCE_TTL_MS = 10_000
const MAX_ROOTS = 8
const PLAN_MAX_ITEMS = 200
const PROJECT_DIRS_TTL_MS = 30_000

export interface PanelServiceOptions {
  claudeDir: string
  /** ручные отметки плана (user.db) */
  overrides: (planPath: string) => Overrides
  /** заголовок сессии по id (из индекса истории) */
  titleOf?: (sessionId: string) => string | undefined
  /** папки, из которых берётся план сессии (по умолчанию — planDirsFor) */
  planDirs?: string[]
}

/**
 * Панель «Агент» для одной сессии: субагенты, задачи, план с уликами, контекст. Всё — из журнала
 * Claude Code и файлов рядом, поэтому работает одинаково для чатов приложения, сессий VS Code и
 * терминала и старых транскриптов. Сборка повторяет claude-agents-view (src/extension.ts, collect).
 */
export class AgentPanelService {
  readonly dirs: ClaudeDirs
  /** план — только отсюда: путь к нему в журнал может написать модель */
  private readonly planDirs: string[]
  private readonly scanner: SessionScanner
  private readonly agentReader = new AgentReader()
  private readonly disk = new TaskDiskReader()
  private readonly evCache = new Map<string, { sig: string; at: number; map: EvidenceMap; progress?: ProgressFile }>()
  private readonly files = new Map<string, string>()
  private projectDirs: { at: number; list: string[] } | null = null
  private flag: { at: number; value: TaskFlagState } | null = null
  private ctxCache = new Map<string, { sig: string; value: ContextView | null }>()

  constructor(private readonly opts: PanelServiceOptions) {
    this.dirs = claudeDirs(opts.claudeDir)
    this.planDirs = opts.planDirs ?? planDirsFor(this.dirs)
    this.scanner = new SessionScanner({ planDirs: this.planDirs })
  }

  private async listProjectDirs(): Promise<string[]> {
    const now = Date.now()
    if (this.projectDirs && now - this.projectDirs.at < PROJECT_DIRS_TTL_MS) return this.projectDirs.list
    let list: string[] = []
    try {
      list = (await readdir(this.dirs.projects, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => join(this.dirs.projects, e.name))
    } catch {
      // папки проектов ещё нет
    }
    this.projectDirs = { at: now, list }
    return list
  }

  /** Журнал сессии по id: он лежит в папке проекта, имя которой — закодированный cwd. */
  async findSessionFile(sessionId: string): Promise<string | null> {
    if (!/^[\w-]{8,80}$/.test(sessionId)) return null
    const known = this.files.get(sessionId)
    if (known) return known
    for (const dir of await this.listProjectDirs()) {
      const p = join(dir, sessionId + '.jsonl')
      try {
        if ((await stat(p)).isFile()) {
          this.files.set(sessionId, p)
          return p
        }
      } catch {
        // нет в этой папке
      }
    }
    // новый проект мог появиться только что
    this.projectDirs = null
    return null
  }

  private agentOpts(req: AgentsAllRequest & { history?: boolean }, now: number): AgentIndexOptions {
    // сессия из истории: отработавшие раньше окна — тоже свёрнутым списком (keepEarlier ставит panel)
    if (req.history) return { stalledMs: (req.stalledMinutes ?? 5) * 60_000, showFinished: true, finishedWindowMs: (req.finishedWindowMinutes ?? 60) * 60_000, aliveWindowMs: Infinity, now, history: true }
    return {
      stalledMs: (req.stalledMinutes ?? 5) * 60_000,
      showFinished: true,
      finishedWindowMs: (req.finishedWindowMinutes ?? 60) * 60_000,
      aliveWindowMs: ALIVE_WINDOW_MS,
      now,
    }
  }

  private async taskFlag(): Promise<TaskFlagState> {
    const now = Date.now()
    if (this.flag && now - this.flag.at < 10_000) return this.flag.value
    const value = await readTaskFlag(this.dirs)
    this.flag = { at: now, value }
    return value
  }

  /**
   * Корни для относительных путей из плана. Claude пишет их относительно проекта
   * (`src/db/medical.ts`), а сессия может идти из домашней папки — поэтому к cwd и папкам
   * рабочей области добавляем каталоги правленых файлов: они и есть корни настоящего проекта.
   */
  private rootsFor(cwd: string | undefined, folders: string[], scan: ScanResult): string[] {
    const out: string[] = []
    const push = (p: string | undefined) => {
      // cwd и правленые файлы — из журнала: сетевой корень берём, только если он внутри сетевой папки рабочей области
      if (!p || out.length >= MAX_ROOTS || isBlockedPath(p, folders)) return
      const norm = resolve(p)
      if (!out.some((x) => x.toLowerCase() === norm.toLowerCase())) out.push(norm)
    }
    push(cwd)
    for (const f of folders) push(f)
    const counts = new Map<string, number>()
    for (const file of scan.touchedFiles) {
      let dir = dirname(file)
      for (let up = 0; up < 3; up++) {
        counts.set(dir, (counts.get(dir) ?? 0) + 1)
        const parent = dirname(dir)
        if (parent === dir) break
        dir = parent
      }
    }
    for (const [dir] of [...counts.entries()].sort((a, b) => b[1] - a[1])) push(dir)
    return out
  }

  private async context(file: string, size: number, mtimeMs: number): Promise<ContextView | null> {
    const sig = size + ':' + mtimeMs
    const hit = this.ctxCache.get(file)
    if (hit && hit.sig === sig) return hit.value
    const value = await readSessionContext(file)
    this.ctxCache.set(file, { sig, value })
    return value
  }

  async panel(req: AgentPanelRequest): Promise<AgentPanelData> {
    const now = Date.now()
    const flag = await this.taskFlag()
    // журнал от окна: сетевой путь — только если сам каталог Claude сетевой
    const asked = req.file && !isBlockedPath(req.file, [this.dirs.root]) ? req.file : undefined
    const file = asked ?? (await this.findSessionFile(req.sessionId))
    const empty = (note: string): AgentPanelData => ({
      sessionId: req.sessionId,
      title: req.title,
      file: file ?? null,
      live: false,
      phase: 'idle',
      agents: [],
      board: null,
      plan: null,
      context: null,
      flag,
      note,
      updatedAt: now,
    })
    if (!file) return empty(t('Журнал сессии ещё не появился — он создаётся с первым сообщением'))
    let st
    try {
      st = await stat(file)
    } catch {
      this.files.delete(req.sessionId)
      return empty(t('Журнал сессии не найден'))
    }
    const live = now - st.mtimeMs < LIVE_WINDOW_MS
    const scan = await this.scanner.scan(file)
    const title = req.title ?? this.opts.titleOf?.(req.sessionId) ?? req.sessionId.slice(0, 8)

    // у этой сессии — все субагенты: отработавшие раньше окна панель показывает свёрнутыми
    const aOpts = { ...this.agentOpts(req, now), keepEarlier: true }
    let agents = await this.agentReader.read(file, req.sessionId, title, scan, aOpts)
    if (req.scope === 'all') {
      const others = await this.allAgents(req)
      const seen = new Set(agents.map((a) => a.filePath))
      agents = [...agents, ...others.filter((a) => !seen.has(a.filePath))]
    }

    const plan = scan.planFilePath ? await readPlan(scan.planFilePath, true, PLAN_MAX_ITEMS, this.planDirs) : undefined
    let planView = null
    if (plan) {
      const autoCheck = req.autoCheck !== false
      let ev: EvidenceMap = new Map()
      let progress: ProgressFile | undefined
      if (autoCheck) {
        const folders = req.folders ?? []
        const roots = this.rootsFor(scan.cwd, folders, scan)
        progress = await loadProgress(plan.filePath, this.planDirs)
        const sig = [plan.filePath, plan.mtimeMs, scan.touchedFiles.size, scan.commands.size, progress?.mtimeMs ?? 0, roots.join(';')].join('|')
        const hit = this.evCache.get(req.sessionId)
        if (hit && hit.sig === sig && now - hit.at < EVIDENCE_TTL_MS) ev = hit.map
        else {
          ev = await resolvePlan(plan, new EvidenceResolver(roots, scan.touchedFiles, scan.commands, plan.mtimeMs, progress, folders))
          this.evCache.set(req.sessionId, { sig, at: now, map: ev, progress })
        }
      }
      planView = planToView(plan, ev, this.opts.overrides(plan.filePath), autoCheck, progress)
    }

    const disk = await this.disk.read(taskDirFor(this.dirs, req.sessionId))
    const board = mergeBoards(req.sessionId, disk, scan.tasks, live) ?? null
    const phase = phaseOf(board, scan.tasks, scan.planAt, agents.some((a) => a.status === 'running'))
    const context = await this.context(file, st.size, st.mtimeMs)

    let note: string | undefined
    if (!board && !planView && !agents.length) {
      note = !flag.enabled
        ? t('Список задач в Claude Code выключен: добавьте {flag}=1 в блок env файла settings.json', { flag: TASK_FLAG })
        : t('В этой сессии не было ни субагентов, ни списка задач, ни режима планирования')
    }
    return { sessionId: req.sessionId, title, file, cwd: scan.cwd, live, phase, agents, board, plan: planView, context, flag, note, updatedAt: now }
  }

  /** «Все активные»: субагенты свежих сессий (за сутки, до 20 сессий с папкой subagents). */
  async allAgents(req: AgentsAllRequest = {}): Promise<AgentRow[]> {
    const now = Date.now()
    const fresh: { file: string; id: string; mtimeMs: number }[] = []
    for (const dir of await this.listProjectDirs()) {
      let names: string[]
      try {
        names = await readdir(dir)
      } catch {
        continue
      }
      for (const n of names) {
        if (!n.endsWith('.jsonl')) continue
        const file = join(dir, n)
        try {
          const st = await stat(file)
          if (now - st.mtimeMs <= ALL_SCOPE_WINDOW_MS) fresh.push({ file, id: n.slice(0, -6), mtimeMs: st.mtimeMs })
        } catch {
          // файл успели удалить
        }
      }
    }
    fresh.sort((a, b) => b.mtimeMs - a.mtimeMs)
    const out: AgentRow[] = []
    let taken = 0
    for (const s of fresh) {
      if (taken >= ALL_SCOPE_MAX_SESSIONS) break
      try {
        if (!(await stat(subagentsDirFor(s.file))).isDirectory()) continue
      } catch {
        continue
      }
      taken++
      const scan = await this.scanner.scan(s.file)
      const title = this.opts.titleOf?.(s.id) ?? s.id.slice(0, 8)
      out.push(...(await this.agentReader.read(s.file, s.id, title, scan, this.agentOpts(req, now))))
    }
    const rank = { running: 0, stalled: 1, idle: 2, failed: 3, stopped: 3, finished: 4 } as const
    out.sort((a, b) => rank[a.status] - rank[b.status] || b.lastActivityAt - a.lastActivityAt)
    return out
  }
}

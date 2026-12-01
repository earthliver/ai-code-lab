// Утилита history: индекс журналов Claude Code и поиск по ним (node:sqlite). С main — управляющий RPC
// по parentPort, с окном — RPC и события по MessagePort (порт присылает main при загрузке окна).
import type { MessagePortMain } from 'electron'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { RpcPeer, redactSecrets, type PortLike } from '@efpat/shared'
import { isInsidePath } from '@efpat/shared/platformPath'
import {
  attachUser,
  exportMarkdown,
  Indexer,
  IndexStore,
  listProjects,
  listSessions,
  loadTranscript,
  msgRaw,
  promptFeed,
  search,
  sessionsByKeys,
  sessionsForFile,
  subagentsOf,
  UserStore,
  type IndexProgress,
} from '@efpat/history'
import { AgentPanelService, SkillCatalog } from '@efpat/agent-kit'
import { parentPortLike } from '../utility-port'
import { Worker } from 'node:worker_threads'
import type { StatsRequest, StatsResult } from '@efpat/shared/stats'

const log = (level: string, msg: string) => {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, src: 'history', msg: redactSecrets(msg) })
  ;(level === 'error' || level === 'warn' ? console.error : console.log)(line)
}

const claudeDir = process.env.EFPAT_CLAUDE_DIR || process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
const indexDir = process.env.EFPAT_INDEX_DIR ?? join(homedir(), '.efpat-index')
const userDbPath = process.env.EFPAT_USER_DB ?? join(indexDir, 'user.db')

const store = new IndexStore(join(indexDir, 'index.db'))
const user = new UserStore(userDbPath)
// подключить до первой транзакции индексатора: ATTACH внутри транзакции запрещён
attachUser(store, user)
const peers = new Set<RpcPeer>()
const broadcast = (name: string, payload: unknown) => {
  for (const p of peers) p.emit(name, payload)
}

const indexer = new Indexer(store, {
  claudeDir,
  // журналы доп. аккаунтов Claude (CLAUDE_CONFIG_DIR = <homes>/<id>) — тоже в историю, с аккаунтом
  accountHomes: process.env.EFPAT_ACCOUNT_HOMES || undefined,
  appTranscriptsDir: process.env.EFPAT_TRANSCRIPTS_DIR || undefined,
  log: (level, msg) => log(level, msg),
  onProgress: (p: IndexProgress) => broadcast('index.progress', p),
  onUpdated: (sessions) => {
    // новое в индексе — посчитанная статистика устарела
    statsCache.clear()
    broadcast('index.updated', { sessions })
  },
})

/** Живые сессии Claude Code: ~/.claude/sessions/<pid>.json (файлы *.key не читаются никогда). */
interface LiveSession {
  pid: number
  key: string
  sessionId: string
  cwd: string | null
  name: string | null
  status: string | null
  entrypoint: string | null
  updatedAt: number | null
}
function liveSessions(): LiveSession[] {
  const dir = join(claudeDir, 'sessions')
  if (!existsSync(dir)) return []
  const out: LiveSession[] = []
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json')) continue
    try {
      const j = JSON.parse(readFileSync(join(dir, f), 'utf8'))
      const pid = Number(j.pid)
      if (!pid || typeof j.sessionId !== 'string') continue
      try {
        process.kill(pid, 0)
      } catch {
        continue
      }
      out.push({
        pid,
        key: `claude:${j.sessionId}`,
        sessionId: j.sessionId,
        cwd: typeof j.cwd === 'string' ? j.cwd : null,
        name: typeof j.name === 'string' ? j.name : null,
        status: typeof j.status === 'string' ? j.status : null,
        entrypoint: typeof j.entrypoint === 'string' ? j.entrypoint : null,
        updatedAt: Number(j.updatedAt) || null,
      })
    } catch {
      // файл пишется — пропускаем до следующего опроса
    }
  }
  return out.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
}

// панель «Агент» и каталог скилов (agent-kit): те же журналы, только чтение
const titleOf = (sessionId: string) => sessionsByKeys(store, user, [`claude:${sessionId}`]).get(`claude:${sessionId}`)?.title ?? undefined
const panels = new AgentPanelService({ claudeDir, overrides: (planPath) => user.planOverrides(planPath), titleOf })
const skills = new SkillCatalog({ claudeDir })

const Folders = z.array(z.string().max(1000)).max(50).optional()
const PanelSchema = z.object({
  sessionId: z.string().regex(/^[\w-]{8,80}$/),
  file: z.string().max(2000).optional(),
  title: z.string().max(500).optional(),
  folders: Folders,
  scope: z.enum(['session', 'all']).optional(),
  history: z.boolean().optional(),
  stalledMinutes: z.number().min(1).max(240).optional(),
  finishedWindowMinutes: z.number().min(1).max(10080).optional(),
  autoCheck: z.boolean().optional(),
})
const AllSchema = z.object({ stalledMinutes: z.number().min(1).max(240).optional(), finishedWindowMinutes: z.number().min(1).max(10080).optional() })
const PlanCheckSchema = z.object({
  planPath: z.string().min(1).max(2000),
  changes: z.array(z.object({ key: z.string().min(1).max(2000), value: z.enum(['done', 'open']).optional() })).max(1000),
  reset: z.boolean().optional(),
})
const SkillsSchema = z.object({ folders: Folders, includeBuiltin: z.boolean().optional() })

const SearchSchema = z.object({
  query: z.string().max(2000),
  scope: z.enum(['all', 'prompts', 'answers', 'tools', 'commands', 'plans']).optional(),
  sort: z.enum(['rel', 'new', 'old']).optional(),
  wholeWords: z.boolean().optional(),
  morphology: z.boolean().optional(),
  limit: z.number().int().min(1).max(500).optional(),
  hitsPerSession: z.number().int().min(1).max(20).optional(),
  remember: z.boolean().optional(),
})
const Key = z.object({ key: z.string().min(1).max(200) })
const FileSessionsSchema = z.object({ path: z.string().min(1).max(2000), includeReads: z.boolean().optional() })

function status() {
  const counts = store.db.prepare("SELECT (SELECT count(*) FROM session WHERE source != 'plan') AS sessions, (SELECT count(*) FROM msg) AS msgs").get() as {
    sessions: number
    msgs: number
  }
  let dbBytes = 0
  try {
    dbBytes = statSync(store.path).size
  } catch {
    // ещё нет
  }
  return { ...indexer.status(), ...counts, dbBytes, claudeDir }
}

// --- статистика (модуль «Статистика»): свёртки в отдельном потоке, кэш — до следующего обновления индекса ---
let statsWorker: Worker | null = null
let statsSeq = 0
const statsWaiting = new Map<number, { resolve: (r: StatsResult) => void; reject: (e: Error) => void }>()
const statsCache = new Map<string, Promise<StatsResult>>()

function statsThread(): Worker {
  if (statsWorker) return statsWorker
  // путь к собранному потоку даёт main (stats.worker?modulePath): вложенную сборку утилита сама не умеет
  const file = process.env.EFPAT_STATS_WORKER
  if (!file) throw new Error('stats worker path is not set')
  const w = new Worker(file, { workerData: { path: store.path } })
  w.on('message', (m: { id: number; result?: StatsResult; error?: string }) => {
    const p = statsWaiting.get(m.id)
    statsWaiting.delete(m.id)
    if (m.error !== undefined) p?.reject(new Error(m.error))
    else p?.resolve(m.result!)
  })
  const down = (e: Error) => {
    for (const p of statsWaiting.values()) p.reject(e)
    statsWaiting.clear()
    statsCache.clear()
    statsWorker = null
  }
  w.on('error', (e) => {
    log('warn', `поток статистики: ${e.message}`) // i18n-ignore лог
    down(e)
  })
  w.on('exit', () => down(new Error('stats worker exited')))
  w.unref()
  statsWorker = w
  return w
}

function statsQuery(req: StatsRequest): Promise<StatsResult> {
  const key = JSON.stringify(req)
  const hit = statsCache.get(key)
  if (hit) return hit
  const id = ++statsSeq
  const run = new Promise<StatsResult>((resolve, reject) => {
    statsWaiting.set(id, { resolve, reject })
    statsThread().postMessage({ id, req })
  })
  statsCache.set(key, run)
  run.catch(() => statsCache.delete(key))
  // кэш небольшой: старые запросы уходят
  if (statsCache.size > 30) statsCache.delete(statsCache.keys().next().value!)
  return run
}

const StatsSchema = z.object({
  from: z.number().int().min(0),
  to: z.number().int().min(0),
  bucket: z.enum(['day', 'week', 'month']),
  tzOffsetMin: z.number().int().min(-900).max(900),
  filters: z
    .object({
      sources: z.array(z.string().max(80)).max(200).optional(),
      projects: z.array(z.string().max(1000)).max(200).optional(),
      models: z.array(z.string().max(200)).max(200).optional(),
      accounts: z.array(z.string().max(200)).max(200).optional(),
    })
    .optional(),
  top: z.number().int().min(1).max(100).optional(),
})

function windowHandlers() {
  return {
    status: () => status(),
    'stats.query': async (p: unknown) => ({ ...(await statsQuery(StatsSchema.parse(p))), indexing: indexer.status().phase !== 'idle' }),
    search: (p: unknown) => {
      const o = SearchSchema.parse(p)
      const res = search(store, user, { ...o, live: liveSessions().map((s) => s.key) })
      if (o.remember && o.query.trim()) user.rememberQuery(o.query)
      return res
    },
    'sessions.list': (p: { project?: string; filter?: string; starredOnly?: boolean; tag?: string; limit?: number; offset?: number }) =>
      listSessions(store, user, {
        project: typeof p?.project === 'string' ? p.project : undefined,
        filter: typeof p?.filter === 'string' ? p.filter : undefined,
        starredOnly: !!p?.starredOnly,
        tag: typeof p?.tag === 'string' ? p.tag : undefined,
        limit: Math.min(Number(p?.limit ?? 500), 2000),
        offset: Number(p?.offset ?? 0),
      }),
    projects: () => listProjects(store),
    feed: (p: { limit?: number; before?: number; filter?: string }) =>
      promptFeed(store, { limit: Math.min(Number(p?.limit ?? 200), 1000), before: p?.before ? Number(p.before) : undefined, filter: typeof p?.filter === 'string' ? p.filter : undefined }),
    'session.get': (p: unknown) => {
      const { key } = Key.parse(p)
      const meta = sessionsByKeys(store, user, [key]).get(key) ?? null
      const files = store.db
        .prepare("SELECT path, group_concat(tool) AS tools, max(last_ts) AS ts FROM file_touch WHERE session = ? AND tool != 'Read' GROUP BY path ORDER BY ts DESC LIMIT 200")
        .all(key)
      const live = liveSessions().find((s) => s.key === key) ?? null
      return { meta, subagents: subagentsOf(store, key), files, live }
    },
    transcript: (p: { key: string; agentId?: string }) => {
      const { key } = Key.parse(p)
      const view = loadTranscript(store, key, typeof p.agentId === 'string' ? p.agentId : '')
      return { ...view, starred: [...user.starredMsgs(key)] }
    },
    'msg.raw': (p: { id: number }) => msgRaw(store, Number(p.id)),
    'export.md': (p: unknown) => {
      const { key } = Key.parse(p)
      const meta = sessionsByKeys(store, user, [key]).get(key)
      return exportMarkdown(store, key, meta?.title ?? key, { project: meta?.project, startedAt: meta?.startedAt })
    },
    live: () => liveSessions(),
    // «Хронология» в проводнике: сессии ИИ, правившие файл
    'file.sessions': (p: unknown) => {
      const o = FileSessionsSchema.parse(p)
      return sessionsForFile(store, user, o.path, { includeReads: o.includeReads, limit: 50 })
    },
    'user.rename': (p: { key: string; title: string | null }) => user.rename(Key.parse(p).key, p.title ?? null),
    'user.note': (p: { key: string; note: string | null }) => user.setNote(Key.parse(p).key, p.note ?? null),
    'user.star': (p: { key: string; starred: boolean }) => user.star(Key.parse(p).key, !!p.starred),
    'user.starMsg': (p: { key: string; uuid: string; block: number; starred: boolean }) => user.starMsg(Key.parse(p).key, String(p.uuid), Number(p.block), !!p.starred),
    'user.tags': (p: { key: string; tags: string[] }) => user.setTags(Key.parse(p).key, Array.isArray(p.tags) ? p.tags.map(String) : []),
    'user.allTags': () => user.allTags(),
    'saved.list': () => user.savedSearches(),
    'saved.add': (p: { name: string; query: string; scope?: string }) => user.saveSearch(String(p.name), String(p.query), p.scope ?? null),
    'saved.delete': (p: { id: number }) => user.deleteSearch(Number(p.id)),
    'search.recent': () => user.recentQueries(),
    'agent.panel': (p: unknown) => {
      const req = PanelSchema.parse(p)
      // журнал — только из папок Claude Code: путь от окна не должен уводить в произвольный файл
      if (req.file && !isInsidePath(join(claudeDir, 'projects'), req.file)) req.file = undefined
      return panels.panel(req)
    },
    'agent.all': (p: unknown) => panels.allAgents(AllSchema.parse(p ?? {})),
    'plan.check': (p: unknown) => {
      const o = PlanCheckSchema.parse(p)
      user.setPlanChecks(o.planPath, o.changes, !!o.reset)
      return true
    },
    'skills.list': (p: unknown) => {
      const o = SkillsSchema.parse(p ?? {})
      return skills.collect({ folders: o.folders, includeBuiltin: o.includeBuiltin, home: homedir() })
    },
    reindex: async () => {
      // полная пересборка: файлы сбрасываются, следующий проход читает всё заново
      store.db.exec("UPDATE source_file SET parser_version = 0")
      await indexer.runFull()
      return status()
    },
  }
}

function attachWindowPort(port: MessagePortMain): void {
  const like: PortLike = {
    postMessage: (m) => port.postMessage(m),
    onMessage: (listener) => {
      const h = (e: Electron.MessageEvent) => listener(e.data)
      port.on('message', h)
      return () => port.off('message', h)
    },
  }
  const peer = new RpcPeer(like, windowHandlers())
  peers.add(peer)
  port.on('close', () => {
    peers.delete(peer)
    peer.close()
  })
  port.start()
  peer.emit('index.progress', indexer.status())
}

const control = new RpcPeer(parentPortLike(), {
  ping: () => ({ pid: process.pid, node: process.versions.node }),
  shutdown: () => {
    indexer.stop()
    try {
      store.db.exec('PRAGMA wal_checkpoint(PASSIVE)')
    } catch {
      // индексатор посреди транзакции — WAL догонится при следующем запуске
    }
    return true
  },
})

process.parentPort.on('message', (e: Electron.MessageEvent) => {
  const data = e.data as { type?: string } | undefined
  if (data?.type === 'window-port' && e.ports[0]) attachWindowPort(e.ports[0])
})
process.on('uncaughtException', (err) => log('error', `uncaught: ${err.stack ?? err.message}`))
process.on('unhandledRejection', (err) => log('error', `unhandled: ${String((err as Error)?.stack ?? err)}`))

log('info', `history запущен, pid ${process.pid}, журналы: ${claudeDir}`)
control.emit('ready', { pid: process.pid })
// первый проход — чуть позже, чтобы окно успело открыться
setTimeout(() => {
  void indexer
    .runFull()
    .catch((e) => log('error', `индексация: ${(e as Error).message}`))
    .finally(() => indexer.watch())
}, 800)

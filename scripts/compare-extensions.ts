/**
 * Сверка agent-kit с расширениями VS Code на одних и тех же данных (критерий этапа 5).
 *
 *   node --import tsx scripts/compare-extensions.ts [--days 14] [--limit 80] [--verbose]
 *
 * Код расширений подгружается как есть (claude-agents-view/out, claude-skills-statusbar/extension.js)
 * с заглушкой модуля `vscode`. Журналы ~/.claude только читаются.
 */
import Module, { createRequire } from 'node:module'
import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import {
  AgentReader,
  EvidenceResolver,
  SessionScanner,
  SkillCatalog,
  TaskDiskReader,
  claudeDirs,
  mergeBoards,
  phaseOf,
  readPlan,
  resolvePlan,
  loadProgress,
  isCloudPath,
} from '../packages/agent-kit/src/index'

const args = process.argv.slice(2)
const arg = (name: string, def: number) => {
  const i = args.indexOf(name)
  return i >= 0 ? Number(args[i + 1]) : def
}
const DAYS = arg('--days', 14)
const LIMIT = arg('--limit', 80)
const VERBOSE = args.includes('--verbose')

const HOME = homedir()
const CLAUDE = join(HOME, '.claude')
const APPS = join(HOME, 'apps')

const vscodeStub = {
  workspace: {
    workspaceFolders: [{ uri: { fsPath: HOME } }],
    getConfiguration: () => ({ get: (_k: string, d?: unknown) => d }),
  },
  window: {},
  EventEmitter: class {
    event = () => ({ dispose() {} })
    fire() {}
    dispose() {}
  },
  ThemeIcon: class {},
  MarkdownString: class {},
  TreeItem: class {},
  Uri: { file: (p: string) => ({ fsPath: p }) },
}
const M = Module as unknown as { _load: (req: string, parent: unknown, isMain: boolean) => unknown }
const origLoad = M._load
M._load = function (req: string, parent: unknown, isMain: boolean) {
  if (req === 'vscode') return vscodeStub
  return origLoad.call(this, req, parent, isMain)
}
const require = createRequire(import.meta.url)
const out = join(APPS, 'claude-agents-view', 'out')
const X = {
  scan: require(join(out, 'sessionScan.js')),
  agents: require(join(out, 'agentIndex.js')),
  plan: require(join(out, 'planIndex.js')),
  evidence: require(join(out, 'evidence.js')),
  progress: require(join(out, 'planProgress.js')),
  disk: require(join(out, 'taskDisk.js')),
  board: require(join(out, 'taskBoard.js')),
  paths: require(join(out, 'paths.js')),
}
const skillsExt = require(join(APPS, 'claude-skills-statusbar', 'extension.js'))

let mismatches = 0
const fail = (what: string, a: unknown, b: unknown) => {
  mismatches++
  console.log(`  ✗ ${what}\n    расширение: ${JSON.stringify(a)}\n    agent-kit:  ${JSON.stringify(b)}`)
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

async function sessions(): Promise<{ file: string; id: string; mtimeMs: number }[]> {
  const list: { file: string; id: string; mtimeMs: number }[] = []
  const root = join(CLAUDE, 'projects')
  const since = Date.now() - DAYS * 86400_000
  for (const d of await readdir(root)) {
    let names: string[]
    try {
      names = await readdir(join(root, d))
    } catch {
      continue
    }
    for (const n of names) {
      if (!n.endsWith('.jsonl')) continue
      const file = join(root, d, n)
      const st = await stat(file)
      if (st.mtimeMs >= since) list.push({ file, id: n.slice(0, -6), mtimeMs: st.mtimeMs })
    }
  }
  return list.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, LIMIT)
}

async function compareSessions(): Promise<void> {
  const dirs = claudeDirs(CLAUDE)
  const now = Date.now()
  const extScanner = new X.scan.SessionScanner()
  const ourScanner = new SessionScanner()
  const ourAgents = new AgentReader()
  const extDisk = new X.disk.TaskDiskReader()
  const ourDisk = new TaskDiskReader()
  const opts = { stalledMs: 5 * 60_000, showFinished: true, finishedWindowMs: 60 * 60_000, now }
  const stats = { sessions: 0, agents: 0, tasks: 0, plans: 0, planItems: 0, autoDone: 0, cloudSkipped: 0, metaModels: 0 }

  for (const s of await sessions()) {
    stats.sessions++
    const a = await extScanner.scan(s.file)
    const b = await ourScanner.scan(s.file)
    const tag = `${s.id.slice(0, 8)} ${s.file.split(/[\\/]/).slice(-2, -1)[0]}`
    if (VERBOSE) console.log(`· ${tag}`)
    if (a.planFilePath !== b.planFilePath) fail(`${tag}: путь плана`, a.planFilePath, b.planFilePath)
    if (a.touchedFiles.size !== b.touchedFiles.size || a.commands.size !== b.commands.size)
      fail(`${tag}: улики (файлы/команды)`, [a.touchedFiles.size, a.commands.size], [b.touchedFiles.size, b.commands.size])

    // субагенты: только обычные (агентов Workflow расширение не видит). «Сейчас» — конец сессии,
    // иначе окно «живых» (сутки) у обеих сторон отсекает всех агентов старых сессий
    const at = { ...opts, now: s.mtimeMs + 60_000 }
    const ea = (await X.agents.readAgents(s.file, s.id, 't', a, at)) as { id: string; status: string; model?: string; currentTool?: string; contextTokens: number; description?: string }[]
    const oa = (await ourAgents.read(s.file, s.id, 't', b, { ...at, aliveWindowMs: 24 * 3600_000 })).filter((x) => !x.workflow)
    const pick = (x: { id: string; status: string; currentTool?: string; contextTokens: number }) => [x.id, x.status, x.currentTool ?? null, x.contextTokens]
    stats.agents += ea.length
    if (!same(ea.map(pick), oa.map(pick))) fail(`${tag}: субагенты`, ea.map(pick), oa.map(pick))
    for (const x of ea) {
      const y = oa.find((o) => o.id === x.id)
      if (!y) continue
      if (x.description && y.description !== x.description) fail(`${tag}: описание агента ${x.id}`, x.description, y.description)
      // модель: расширение знает её из запуска или транскрипта; agent-kit ещё и из .meta.json — это дополнение
      if (x.model && y.model !== x.model) fail(`${tag}: модель агента ${x.id}`, x.model, y.model)
      if (!x.model && y.model) stats.metaModels++
    }

    // задачи
    const live = now - s.mtimeMs < 2 * 60_000
    const eb = X.board.mergeBoards(s.id, await extDisk.read(X.paths.taskDirFor(s.id)), a.tasks, live)
    const ob = mergeBoards(s.id, await ourDisk.read(join(dirs.tasks, s.id)), b.tasks, live)
    const tasksOf = (bd: { tasks: { id: string; status: string; subject: string }[] } | undefined) => bd?.tasks.map((t) => [t.id, t.status, t.subject]) ?? null
    stats.tasks += eb?.tasks.length ?? 0
    if (!same(tasksOf(eb), tasksOf(ob))) fail(`${tag}: задачи`, tasksOf(eb), tasksOf(ob))
    const ep = X.board.phaseOf(eb, a.tasks, a.planAt, ea.some((x) => x.status === 'running'))
    const op = phaseOf(ob, b.tasks, b.planAt, oa.some((x) => x.status === 'running'))
    if (ep !== op) fail(`${tag}: фаза`, ep, op)

    // план и улики
    if (a.planFilePath) {
      const epl = await X.plan.loadPlan(a.planFilePath, 'session', 200)
      const opl = await readPlan(b.planFilePath!, true, 200)
      if (!epl || !opl) {
        if (!!epl !== !!opl) fail(`${tag}: план читается`, !!epl, !!opl)
        continue
      }
      stats.plans++
      const keys = (p: { flat: { key: string; isGroup: boolean }[] }) => p.flat.map((i) => i.key)
      if (!same(keys(epl), keys(opl))) fail(`${tag}: пункты плана`, keys(epl).length, keys(opl).length)
      // корни — как в расширении: cwd, папки (заглушка — домашняя) и каталоги правленых файлов
      const roots: string[] = []
      const push = (p?: string) => {
        if (!p || roots.length >= 8) return
        const n = resolve(p)
        if (!roots.some((r) => r.toLowerCase() === n.toLowerCase())) roots.push(n)
      }
      push(a.cwd)
      push(HOME)
      const counts = new Map<string, number>()
      for (const f of a.touchedFiles as Set<string>) {
        let dir = dirname(f)
        for (let up = 0; up < 3; up++) {
          counts.set(dir, (counts.get(dir) ?? 0) + 1)
          const parent = dirname(dir)
          if (parent === dir) break
          dir = parent
        }
      }
      for (const [d] of [...counts.entries()].sort((x, y) => y[1] - x[1])) push(d)
      // пункты с путями в облачных папках расширение не переживает (readdir заглушек висит) — их в сверку не берём
      const cloudy = (i: { tokens: { kind: string; text: string }[] }) => i.tokens.some((t) => t.kind !== 'cmd' && roots.some((r) => isCloudPath(resolve(r, t.text))))
      const skip = new Set(opl.flat.filter((i) => !i.isGroup && cloudy(i)).map((i) => i.key))
      stats.cloudSkipped += skip.size
      epl.flat = epl.flat.filter((i: { key: string }) => !skip.has(i.key))
      opl.flat = opl.flat.filter((i) => !skip.has(i.key))
      const eprog = await X.progress.loadProgress(epl.filePath)
      const oprog = await loadProgress(opl.filePath)
      const eev = await X.evidence.resolvePlan(epl, new X.evidence.EvidenceResolver(roots, a.touchedFiles, a.commands, epl.mtimeMs, eprog))
      const oev = await resolvePlan(opl, new EvidenceResolver(roots, b.touchedFiles, b.commands, opl.mtimeMs, oprog))
      const doneOf = (m: Map<string, { done: boolean; hits: unknown[] }>) => [...m.entries()].map(([k, v]) => [k, v.done, v.hits.length])
      stats.planItems += oev.size
      stats.autoDone += [...oev.values()].filter((v) => v.done).length
      if (!same(doneOf(eev), doneOf(oev))) fail(`${tag}: улики плана`, doneOf(eev).filter(([, d]) => d).length, doneOf(oev).filter(([, d]) => d).length)
    }
  }
  console.log(
    `Сессии: ${stats.sessions} за ${DAYS} дн. · субагентов ${stats.agents} · задач ${stats.tasks} · планов ${stats.plans} ` +
      `(пунктов ${stats.planItems}, по уликам сделано ${stats.autoDone}; с облачными путями пропущено ${stats.cloudSkipped}); модель из .meta.json дополнительно у ${stats.metaModels} агентов`,
  )
}

async function compareSkills(): Promise<void> {
  const ext = skillsExt._internals.collect() as { skills: Record<string, unknown>[]; counts: Record<string, number>; session: unknown }
  const ours = await new SkillCatalog({ claudeDir: CLAUDE }).collect({ folders: [HOME] })
  const view = (s: Record<string, unknown>) => [s.name, s.source, s.description, s.file, s.manualOnly, s.modelOnly, s.problems, s.notes, s.seenDescription, s.inSession]
  const ev = ext.skills.map(view)
  const ov = ours.skills.map((s) => view(s as unknown as Record<string, unknown>))
  if (ev.length !== ov.length) fail('скилы: число', ev.length, ov.length)
  for (let i = 0; i < Math.max(ev.length, ov.length); i++) if (!same(ev[i], ov[i])) fail(`скил ${String(ev[i]?.[0] ?? ov[i]?.[0])}`, ev[i], ov[i])
  if (!same(ext.counts, ours.counts)) fail('скилы: счётчики', ext.counts, ours.counts)
  console.log(`Скилы: ${ours.counts.count} (проблем ${ours.counts.problems}); источники ${JSON.stringify(ours.counts)}`)
}

await compareSkills()
await compareSessions()
console.log(mismatches ? `Расхождений: ${mismatches}` : 'Расхождений нет')
process.exit(mismatches ? 1 : 0)

// Утилита terminal: псевдотерминалы для вкладок «Терминал» (ConPTY через node-pty, готовая сборка N-API — без
// компилятора и без пересборки под Electron). node-pty не попадает в бандл: main передаёт путь к его папке
// (EFPAT_NODE_PTY — node_modules при разработке, resources\node-pty в сборке).
// Завершение в Windows — только `taskkill /T /F` по дереву оболочки: pty.kill() в Windows запускает служебный скрипт
// через child_process.fork, а с выключенным предохранителем RunAsNode это запустило бы вторую копию приложения.
// В macOS/Linux оболочка — лидер своей сессии (spawn-helper node-pty), гасится сигналом группе.
// С окном — RPC по MessagePort (term.create / attach / write / resize / kill, события term.data / term.exit),
// с main — ping и shutdown.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { basename, delimiter, isAbsolute, join } from 'node:path'

// запрет поиска исполняемых файлов в рабочей папке дочернего процесса (см. main/lang-env.ts)
process.env.NoDefaultCurrentDirectoryInExePath = '1'
const taskkillExe = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe')
import type { MessagePortMain } from 'electron'
import type { IPty } from 'node-pty'
import { z } from 'zod'
import { RpcPeer, type PortLike } from '@efpat/shared'
import { killProcessGroup } from '@efpat/shared/processGroup'
import { t } from '@efpat/shared/i18n'
import { parentPortLike } from '../utility-port'

const log = (level: string, msg: string) => {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, src: 'terminal', msg })
  ;(level === 'error' || level === 'warn' ? console.error : console.log)(line)
}

const pty = createRequire(import.meta.url)(process.env.EFPAT_NODE_PTY ?? 'node-pty') as typeof import('node-pty')

/** Сколько вывода помнить на терминал: вкладка после перезагрузки окна дорисует экран из этого хвоста. */
const KEEP_BYTES = 256 * 1024

interface Term {
  pty: IPty
  shell: string
  cwd: string
  tail: string
  pending: string
  timer?: NodeJS.Timeout
  exited: boolean
  exitCode?: number
}
const terms = new Map<string, Term>()
const peers = new Set<RpcPeer>()
const broadcast = (event: string, payload: unknown) => peers.forEach((p) => p.emit(event, payload))

const IS_WIN = process.platform === 'win32'

/**
 * Оболочка. Windows: pwsh (PowerShell 7), если есть в PATH, иначе Windows PowerShell; cmd — по выбору.
 * macOS/Linux: оболочка пользователя ($SHELL; zsh в macOS) как login, как в Terminal.app; zsh и bash — по выбору.
 * Выбор не для этой ОС — как «auto» (настройки общие для обеих ОС).
 */
export function resolveShell(choice: string, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): { file: string; args: string[]; name: string } {
  if (platform !== 'win32') {
    if ((choice === 'zsh' || choice === 'bash') && existsSync(`/bin/${choice}`)) return { file: `/bin/${choice}`, args: ['-l'], name: choice }
    const own = env.SHELL && isAbsolute(env.SHELL) && existsSync(env.SHELL) ? env.SHELL : platform === 'darwin' ? '/bin/zsh' : '/bin/bash'
    return { file: own, args: ['-l'], name: basename(own) }
  }
  const onPath = (exe: string) => (env.PATH ?? '').split(delimiter).some((d) => d && existsSync(join(d, exe)))
  if (choice === 'cmd') return { file: 'cmd.exe', args: [], name: 'cmd' }
  if (choice === 'pwsh' || (choice === 'auto' && onPath('pwsh.exe'))) return { file: 'pwsh.exe', args: ['-NoLogo'], name: 'pwsh' }
  return { file: 'powershell.exe', args: ['-NoLogo'], name: 'PowerShell' }
}

/** Окружение оболочки: как у пользователя, без служебных переменных приложения. */
function shellEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || k.startsWith('EFPAT_') || k === 'ELECTRON_RUN_AS_NODE' || k.startsWith('VSCODE_')) continue
    env[k] = v
  }
  env.TERM_PROGRAM = 'AICodeLab'
  env.COLORTERM = 'truecolor'
  // приложение из Dock/Finder запущено без LANG — zsh показал бы кириллицу знаками «?»
  if (!IS_WIN && !env.LANG && !env.LC_ALL && !env.LC_CTYPE) env.LANG = 'en_US.UTF-8'
  return env
}

/** Claude Code приложения (Remote Control, вход основного аккаунта): путь даёт main. */
function claudeProgram(args: string[]): { file: string; args: string[]; name: string } {
  const exe = process.env.EFPAT_CLAUDE_EXE
  if (!exe || !existsSync(exe)) throw Object.assign(new Error(t('Claude Code в этой сборке недоступен')), { code: 'NO_CLAUDE' })
  return { file: exe, args, name: 'Claude Code' }
}

function killTree(pid: number): void {
  if (!IS_WIN) {
    void killProcessGroup(pid, 1000)
    return
  }
  try {
    spawn(taskkillExe, ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => undefined)
  } catch {
    // процесса уже нет
  }
}

const Create = z.object({
  id: z.string().regex(/^[\w-]{1,64}$/),
  cwd: z.string().max(2000).optional(),
  shell: z.enum(['auto', 'pwsh', 'powershell', 'cmd', 'zsh', 'bash']).default('auto'),
  cols: z.number().int().min(2).max(1000),
  rows: z.number().int().min(1).max(500),
  // вместо оболочки — Claude Code (Remote Control): только claude.exe приложения, аргументы — без управляющих символов
  claude: z
    .object({ args: z.array(z.string().max(300).regex(/^[^\x00-\x1f\x7f]*$/)).max(12) })
    .optional(),
})
const Id = z.object({ id: z.string().min(1).max(64) })
const Write = z.object({ id: z.string().min(1).max(64), data: z.string().max(1_000_000) })
const Resize = z.object({ id: z.string().min(1).max(64), cols: z.number().int().min(2).max(1000), rows: z.number().int().min(1).max(500) })

function flush(id: string, term: Term): void {
  term.timer = undefined
  if (!term.pending) return
  broadcast('term.data', { id, data: term.pending })
  term.pending = ''
}

function create(p: unknown): { id: string; pid: number; shell: string; cwd: string } {
  const req = Create.parse(p)
  const existing = terms.get(req.id)
  if (existing && !existing.exited) return { id: req.id, pid: existing.pty.pid, shell: existing.shell, cwd: existing.cwd }
  const cwd = req.cwd && existsSync(req.cwd) && statSync(req.cwd).isDirectory() ? req.cwd : homedir()
  const sh = req.claude ? claudeProgram(req.claude.args) : resolveShell(req.shell)
  const proc = pty.spawn(sh.file, sh.args, { name: 'xterm-256color', cols: req.cols, rows: req.rows, cwd, env: shellEnv(), useConpty: true })
  const term: Term = { pty: proc, shell: sh.name, cwd, tail: '', pending: '', exited: false }
  terms.set(req.id, term)
  proc.onData((d) => {
    term.tail = (term.tail + d).slice(-KEEP_BYTES)
    term.pending += d
    // вывод приходит мелкими кусками — в окно пачкой раз в 8 мс
    term.timer ??= setTimeout(() => flush(req.id, term), 8)
  })
  proc.onExit((e) => {
    flush(req.id, term)
    term.exited = true
    term.exitCode = e.exitCode
    broadcast('term.exit', { id: req.id, exitCode: e.exitCode })
  })
  log('info', `терминал ${req.id}: ${sh.file}${req.claude ? ` ${req.claude.args[0] ?? ''}` : ''}, pid ${proc.pid}, ${cwd}`)
  return { id: req.id, pid: proc.pid, shell: sh.name, cwd }
}

function kill(id: string): boolean {
  const term = terms.get(id)
  if (!term) return false
  terms.delete(id)
  clearTimeout(term.timer)
  if (!term.exited) killTree(term.pty.pid)
  return true
}

function windowHandlers(): Record<string, (p: unknown) => unknown> {
  return {
    'term.create': create,
    // вкладка открылась заново (перезагрузка окна, перетаскивание): хвост вывода, если терминал ещё жив
    'term.attach': (p: unknown) => {
      const term = terms.get(Id.parse(p).id)
      return term ? { tail: term.tail, exited: term.exited, exitCode: term.exitCode, shell: term.shell, cwd: term.cwd, pid: term.pty.pid } : null
    },
    'term.write': (p: unknown) => {
      const r = Write.parse(p)
      const term = terms.get(r.id)
      if (!term || term.exited) throw Object.assign(new Error(t('Терминал завершён')), { code: 'EXITED' })
      term.pty.write(r.data)
      return true
    },
    'term.resize': (p: unknown) => {
      const r = Resize.parse(p)
      const term = terms.get(r.id)
      if (term && !term.exited) term.pty.resize(r.cols, r.rows)
      return true
    },
    'term.kill': (p: unknown) => kill(Id.parse(p).id),
    'term.list': () => [...terms.entries()].map(([id, x]) => ({ id, pid: x.pty.pid, shell: x.shell, cwd: x.cwd, exited: x.exited })),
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
}

const control = new RpcPeer(parentPortLike(), {
  ping: () => ({ pid: process.pid, terminals: terms.size }),
  shutdown: () => {
    for (const id of [...terms.keys()]) kill(id)
    return true
  },
})

process.parentPort.on('message', (e: Electron.MessageEvent) => {
  const data = e.data as { type?: string } | undefined
  if (data?.type === 'window-port' && e.ports[0]) attachWindowPort(e.ports[0])
})
// утилиту гасят (выход, сбой main) — оболочки не оставляем сиротами; в 'exit' — только синхронно
process.on('exit', () => {
  for (const term of terms.values()) {
    if (term.exited) continue
    if (IS_WIN) spawnSync(taskkillExe, ['/PID', String(term.pty.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 3000 })
    else {
      try {
        process.kill(-term.pty.pid, 'SIGKILL')
      } catch {
        // группы уже нет
      }
    }
  }
})
process.on('uncaughtException', (err) => log('error', `uncaught: ${err.stack ?? err.message}`))
log('info', `terminal запущен, pid ${process.pid}`)
control.emit('ready', { pid: process.pid })

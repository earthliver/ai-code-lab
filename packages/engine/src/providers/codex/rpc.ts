import { closeSync, existsSync, openSync, readSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import type { ChildProcess } from 'node:child_process'
import { redactSecrets } from '@efpat/shared'
import { t } from '@efpat/shared/i18n'
import { killTree, spawnHidden } from '../../proc/spawn'

// Codex app-server (спайк S7, docs/SPIKES.md): JSON-RPC построчно по stdio, без поля `jsonrpc`. Запросы клиента —
// {id, method, params} → {id, result | error}; уведомления сервера — {method, params}; запросы сервера (подтверждения,
// вопросы) — {id, method, params}, ответ — {id, result}. Типы протокола: `codex app-server generate-ts --out <папка>`.

/** codex.exe из npm-пакета (обёртка npm `codex.cmd` лишь помечает установку — запускаем бинарник напрямую). */
const NPM_CODEX = join('@openai', 'codex', 'node_modules', '@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe')

/** Где искать Codex CLI: EFPAT_CODEX_EXE (тесты и необычные установки), затем глобальный npm пользователя. */
export function findCodexExe(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  if (env.EFPAT_CODEX_EXE) return existsSync(env.EFPAT_CODEX_EXE) ? env.EFPAT_CODEX_EXE : null
  if (platform !== 'win32') return findCodexPosix(env, platform)
  const appData = env.APPDATA ?? join(homedir(), 'AppData', 'Roaming')
  const npm = join(appData, 'npm', 'node_modules', NPM_CODEX)
  return existsSync(npm) ? npm : null
}

/** Mach-O (в том числе универсальный) или ELF — по первым байтам. */
function isNativeBinary(p: string): boolean {
  try {
    const fd = openSync(p, 'r')
    const b = Buffer.alloc(4)
    readSync(fd, b, 0, 4, 0)
    closeSync(fd)
    const m = b.readUInt32BE(0)
    return [0xcffaedfe, 0xcefaedfe, 0xfeedfacf, 0xfeedface, 0xcafebabe, 0x7f454c46].includes(m)
  } catch {
    return false
  }
}

/** Бинарник из npm-пакета @openai/codex (папка пакета): пакет платформы лежит внутри или рядом. */
function codexInPackage(pkgRoot: string, platform: NodeJS.Platform, arch: string): string | null {
  const triple = `${arch === 'arm64' ? 'aarch64' : 'x86_64'}-${platform === 'darwin' ? 'apple-darwin' : 'unknown-linux-musl'}`
  const pkg = `codex-${platform}-${arch}`
  const bases = [join(pkgRoot, 'node_modules', '@openai', pkg), join(pkgRoot, '..', pkg), pkgRoot]
  for (const b of bases)
    for (const rel of [join('vendor', triple, 'bin', 'codex'), join('vendor', triple, 'codex', 'codex')]) {
      const p = join(b, rel)
      if (existsSync(p)) return p
    }
  return null
}

/**
 * macOS/Linux: `codex` из Homebrew (бинарник), из глобального npm (обёртка `bin/codex.js` → бинарник пакета платформы:
 * в собранном приложении Electron не запустит .js как Node) или из PATH (окружение входа). Путь — настоящий, без ссылок.
 */
function findCodexPosix(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, arch: string = process.arch): string | null {
  const fromLink = (p: string): string | null => {
    let real: string
    try {
      real = realpathSync(p)
      if (!statSync(real).isFile()) return null
    } catch {
      return null
    }
    // обёртка npm: <prefix>/lib/node_modules/@openai/codex/bin/codex.js
    if (/\.(c|m)?js$/.test(real)) return codexInPackage(dirname(dirname(real)), platform, arch)
    // только настоящий бинарник (Mach-O, ELF): чужие обёртки-скрипты с именем codex в PATH пропускаем
    return isNativeBinary(real) ? real : null
  }
  const home = env.HOME ?? homedir()
  const npmRoots = ['/opt/homebrew/lib/node_modules', '/usr/local/lib/node_modules', join(home, '.npm-global', 'lib', 'node_modules')]
  const pathDirs = (env.PATH ?? '').split(':').filter((d) => d.startsWith('/'))
  // сначала PATH пользователя (окружение входа), затем обычные места Homebrew
  for (const dir of [...pathDirs, '/opt/homebrew/bin', '/usr/local/bin']) {
    const hit = fromLink(join(dir, 'codex'))
    if (hit) return hit
  }
  for (const r of npmRoots) {
    const hit = codexInPackage(join(r, '@openai', 'codex'), platform, arch)
    if (hit) return hit
  }
  return null
}

/** Подделка app-server в тестах — скрипт Node: запускаем им же (в Electron — как Node). */
function command(exe: string, args: string[], env: Record<string, string | undefined>): { command: string; args: string[]; env: Record<string, string | undefined> } {
  if (/\.(m?js|ts)$/i.test(exe)) return { command: process.execPath, args: [exe, ...args], env: { ...env, ELECTRON_RUN_AS_NODE: '1' } }
  return { command: exe, args, env }
}

export class CodexRpcError extends Error {
  constructor(
    message: string,
    readonly code: number | string,
    readonly data?: unknown,
  ) {
    super(message)
  }
}

export interface CodexServerRequest {
  id: number | string
  method: string
  params: unknown
}

interface Pending {
  method: string
  ok: (v: unknown) => void
  bad: (e: Error) => void
  timer?: NodeJS.Timeout
}

/** Соединение с одним процессом `codex app-server`. */
export class CodexRpc {
  private seq = 0
  private readonly pending = new Map<number, Pending>()
  private stderrTail = ''
  private closed = false
  onNotification?: (method: string, params: unknown) => void
  onRequest?: (req: CodexServerRequest) => void
  onExit?: (message: string) => void

  constructor(private readonly child: ChildProcess) {
    createInterface({ input: child.stdout! }).on('line', (line) => this.line(line))
    child.once('exit', (code) => {
      this.closed = true
      const why = code === 0 || code === null ? t('Codex завершился') : t('Codex завершился с кодом {code}', { code })
      const tail = this.stderrTail.trim() ? `: ${redactSecrets(this.stderrTail.trim()).slice(-300)}` : ''
      for (const p of this.pending.values()) {
        clearTimeout(p.timer)
        p.bad(new CodexRpcError(why + tail, 'EXITED'))
      }
      this.pending.clear()
      this.onExit?.(why + tail)
    })
    child.once('error', (e) => this.onExit?.(redactSecrets(e.message)))
  }

  /** хвост stderr для сообщения об ошибке (без секретов — вычищается при выводе) */
  noteStderr(text: string): void {
    this.stderrTail = (this.stderrTail + text).slice(-2000)
  }

  get alive(): boolean {
    return !this.closed
  }

  private line(line: string): void {
    let m: { id?: number | string; method?: string; params?: unknown; result?: unknown; error?: { code?: number; message?: string; data?: unknown } }
    try {
      m = JSON.parse(line)
    } catch {
      return
    }
    if (m.method === undefined && m.id !== undefined) {
      const p = this.pending.get(Number(m.id))
      if (!p) return
      this.pending.delete(Number(m.id))
      clearTimeout(p.timer)
      if (m.error) p.bad(new CodexRpcError(`${p.method}: ${m.error.message ?? 'error'}`, m.error.code ?? 'ERROR', m.error.data))
      else p.ok(m.result)
      return
    }
    if (m.method === undefined) return
    if (m.id !== undefined) this.onRequest?.({ id: m.id, method: m.method, params: m.params })
    else this.onNotification?.(m.method, m.params)
  }

  private write(msg: unknown): void {
    if (this.closed) return
    this.child.stdin?.write(`${JSON.stringify(msg)}\n`)
  }

  call<T>(method: string, params?: unknown, timeoutMs = 60_000): Promise<T> {
    if (this.closed) return Promise.reject(new CodexRpcError(t('Codex не запущен'), 'EXITED'))
    const id = ++this.seq
    return new Promise<T>((ok, bad) => {
      const p: Pending = { method, ok: ok as (v: unknown) => void, bad }
      if (timeoutMs > 0)
        p.timer = setTimeout(() => {
          this.pending.delete(id)
          bad(new CodexRpcError(t('Codex не ответил на {method} за {s} с', { method, s: Math.round(timeoutMs / 1000) }), 'TIMEOUT'))
        }, timeoutMs)
      this.pending.set(id, p)
      this.write({ id, method, params })
    })
  }

  notify(method: string, params?: unknown): void {
    this.write(params === undefined ? { method } : { method, params })
  }

  respond(id: number | string, result: unknown): void {
    this.write({ id, result })
  }

  respondError(id: number | string, code: number, message: string): void {
    this.write({ id, error: { code, message } })
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.child.stdin?.end()
    if (this.child.pid && this.child.exitCode === null) void killTree(this.child.pid)
  }
}

export interface CodexInit {
  userAgent: string
  codexHome: string
}

/** Запустить `codex app-server` и представиться (initialize → initialized). */
export async function startCodex(o: { exe: string; cwd: string; env: Record<string, string | undefined>; appVersion: string; log?: (msg: string) => void }): Promise<{ rpc: CodexRpc; init: CodexInit }> {
  const c = command(o.exe, ['app-server'], { ...o.env, CODEX_MANAGED_BY_NPM: '1' })
  let rpc: CodexRpc | undefined
  const child = spawnHidden({ command: c.command, args: c.args, cwd: o.cwd, env: c.env, onStderr: (s) => rpc?.noteStderr(s) })
  rpc = new CodexRpc(child)
  try {
    const init = await rpc.call<CodexInit>('initialize', { clientInfo: { name: 'ai-code-lab', title: 'AI Code Lab', version: o.appVersion }, capabilities: null }, 30_000)
    rpc.notify('initialized')
    return { rpc, init }
  } catch (e) {
    rpc.close()
    throw e
  }
}

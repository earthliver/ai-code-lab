import { spawn, type ChildProcess } from 'node:child_process'
import { DETACH_GROUP, killProcessGroup } from '@efpat/shared/processGroup'

/** Реестр запущенных дочерних процессов: при закрытии приложения гасим всё дерево. */
const live = new Set<ChildProcess>()

export function trackChild(child: ChildProcess): void {
  live.add(child)
  child.once('exit', () => live.delete(child))
}

export function livePids(): number[] {
  return [...live].map((c) => c.pid).filter((p): p is number => typeof p === 'number')
}

/** Убить дерево процессов (на Windows дети переживают родителя; в macOS/Linux — вся группа, см. spawnHidden). */
export function killTree(pid: number): Promise<void> {
  if (process.platform !== 'win32') return killProcessGroup(pid)
  return new Promise((resolve) => {
    const k = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    k.on('exit', () => resolve())
    k.on('error', () => resolve())
  })
}

export async function killAll(): Promise<void> {
  await Promise.all(livePids().map(killTree))
}

export interface HiddenSpawnOptions {
  command: string
  args: string[]
  cwd?: string
  env: Record<string, string | undefined>
  signal?: AbortSignal
  onStderr?: (text: string) => void
}

/** Запуск без консольного окна; stderr уходит в колбэк (в журнал — только после вычистки секретов). */
export function spawnHidden(o: HiddenSpawnOptions): ChildProcess {
  const child = spawn(o.command, o.args, {
    cwd: o.cwd,
    env: o.env as NodeJS.ProcessEnv,
    windowsHide: true,
    // macOS/Linux: своя группа — killTree гасит и всё, что запустил процесс
    detached: DETACH_GROUP,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  trackChild(child)
  child.stderr?.setEncoding('utf8')
  child.stderr?.on('data', (d: string) => o.onStderr?.(d))
  if (o.signal) {
    const onAbort = () => {
      if (child.pid && child.exitCode === null) void killTree(child.pid)
    }
    if (o.signal.aborted) onAbort()
    else o.signal.addEventListener('abort', onAbort, { once: true })
  }
  return child
}

/**
 * Дерево процессов в macOS и Linux. Дочерний процесс запускается своей группой (`detached: DETACH_GROUP`), и всё,
 * что он запустил (оболочки инструментов, MCP-серверы, git-remote-https), гасится одним сигналом группе. В Windows —
 * `taskkill /T /F` у каждого вызывающего (как было); там этот модуль не используется.
 *
 * Только для Node.
 */

/** Запускать дочерний процесс своей группой процессов: только вне Windows (там группы нет, дерево гасит taskkill). */
export const DETACH_GROUP = process.platform !== 'win32'

function signalGroup(pid: number, sig: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-pid, sig)
    return true
  } catch {
    // не лидер группы (запущен без своей группы) — хотя бы сам процесс
    try {
      process.kill(pid, sig)
      return true
    } catch {
      return false
    }
  }
}

/**
 * Погасить группу процессов: SIGTERM, ждём до `graceMs`, затем SIGKILL. Готово, когда группы больше нет
 * (или после SIGKILL).
 */
export async function killProcessGroup(pid: number, graceMs = 2000): Promise<void> {
  if (!signalGroup(pid, 'SIGTERM')) return
  const until = Date.now() + graceMs
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 100))
    if (!signalGroup(pid, 0)) return
  }
  signalGroup(pid, 'SIGKILL')
}

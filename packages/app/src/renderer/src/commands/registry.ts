/** Реестр команд: всё, что делает пользователь из меню, палитры и клавиш, — команда с id. */
export interface Command {
  id: string
  title: string
  category?: string
  icon?: string
  /** доступна ли команда сейчас (скрывает её в палитре) */
  when?: () => boolean
  run: (...args: unknown[]) => unknown
}

const commands = new Map<string, Command>()
const listeners = new Set<() => void>()

export function registerCommand(cmd: Command): () => void {
  commands.set(cmd.id, cmd)
  listeners.forEach((l) => l())
  return () => {
    if (commands.get(cmd.id) === cmd) commands.delete(cmd.id)
    listeners.forEach((l) => l())
  }
}

export function registerCommands(list: Command[]): () => void {
  const disposers = list.map(registerCommand)
  return () => disposers.forEach((d) => d())
}

export function getCommand(id: string): Command | undefined {
  return commands.get(id)
}

export function allCommands(): Command[] {
  return [...commands.values()]
}

export function onCommandsChanged(l: () => void): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}

export async function executeCommand(id: string, ...args: unknown[]): Promise<unknown> {
  const cmd = commands.get(id)
  if (!cmd) {
    console.warn(`Команда не найдена: ${id}`)
    return undefined
  }
  if (cmd.when && !cmd.when()) return undefined
  return cmd.run(...args)
}

export function commandLabel(cmd: Command): string {
  return cmd.category ? `${cmd.category}: ${cmd.title}` : cmd.title
}

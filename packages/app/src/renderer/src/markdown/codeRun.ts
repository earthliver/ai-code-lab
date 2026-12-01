// Выполнение блока кода из ответа (кнопка ▶) в выбранной консоли — «скрипт запустился в какой-то
// консоли по умолчанию, а не в той, что нужна». Список консолей — что найдено на машине (движок, proc/shells.ts); выбор
// запоминается отдельно для PowerShell, bash и cmd («Настройки» хранят `chat.runShell`).

export type ShellId = 'powershell' | 'pwsh' | 'cmd' | 'gitbash'
export type ShellFamily = 'ps' | 'sh' | 'cmd'

export interface ShellOption {
  id: ShellId
  label: string
}

/** Чем выполнить блок кода чата: только у агента Claude и не в режиме планирования (Items.tsx, контекст CodeRun). */
export interface CodeRunner {
  run(command: string, shell: ShellId): Promise<unknown>
  shells: readonly ShellOption[]
  /** консоль блока этого языка по умолчанию; нет подходящей — блок не выполняется */
  shellFor(family: ShellFamily): ShellId | undefined
  remember(family: ShellFamily, shell: ShellId): void
}

const FAMILY: Record<string, ShellFamily> = {
  powershell: 'ps',
  pwsh: 'ps',
  ps1: 'ps',
  ps: 'ps',
  bash: 'sh',
  sh: 'sh',
  shell: 'sh',
  zsh: 'sh',
  cmd: 'cmd',
  bat: 'cmd',
  batch: 'cmd',
}

/** Язык блока → семья консолей; прочие языки (python, json…) кнопкой ▶ не выполняются. */
export const familyOf = (lang: string): ShellFamily | undefined => FAMILY[lang.toLowerCase()]

/**
 * Консоль по умолчанию: выбранная раньше для этой семьи (если она есть на машине), иначе своя — для PowerShell семёрка,
 * если установлена, для bash — Git Bash, для cmd — cmd. Своей нет (bash без Git) — блок не выполняется.
 */
export function defaultShell(family: ShellFamily, available: readonly ShellId[], saved?: ShellId): ShellId | undefined {
  if (saved && available.includes(saved)) return saved
  const own: ShellId[] = family === 'ps' ? ['pwsh', 'powershell'] : family === 'sh' ? ['gitbash'] : ['cmd']
  return own.find((s) => available.includes(s))
}

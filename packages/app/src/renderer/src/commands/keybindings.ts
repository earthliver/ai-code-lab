import { executeCommand, getCommand } from './registry'
import { os, type OS } from '../platform'

export interface Keybinding {
  /** 'ctrl+shift+p' или аккорд 'ctrl+k ctrl+t'; `mod` — ⌘ в macOS, Ctrl в остальных; `cmd` — то же, что `meta` */
  key: string
  command: string
  when?: string
  args?: unknown
}

/**
 * Привычные клавиши VS Code. Пользовательские правила из settings.keybindings идут поверх.
 * `mod` — ⌘ в macOS, Ctrl в Windows (там строки после подстановки — прежние). Ctrl+Tab, Ctrl+PgUp/PgDn и
 * Ctrl+Shift+` — Ctrl и в macOS, как в VS Code.
 */
export const DEFAULT_KEYBINDINGS: Keybinding[] = [
  { key: 'mod+shift+p', command: 'workbench.showCommands' },
  { key: 'f1', command: 'workbench.showCommands' },
  { key: 'mod+p', command: 'workbench.quickOpen' },
  { key: 'mod+e', command: 'workbench.quickOpen' },
  { key: 'mod+b', command: 'workbench.toggleSidebar' },
  { key: 'mod+alt+b', command: 'workbench.toggleSecondarySidebar' },
  { key: 'mod+j', command: 'workbench.togglePanel' },
  { key: 'mod+shift+e', command: 'workbench.view.explorer' },
  { key: 'mod+shift+h', command: 'workbench.view.history' },
  { key: 'mod+shift+g', command: 'workbench.view.git' },
  { key: 'mod+shift+f', command: 'search.open' },
  { key: 'mod+\\', command: 'editor.splitRight' },
  { key: 'mod+w', command: 'editor.close' },
  { key: 'ctrl+f4', command: 'editor.close' },
  { key: 'mod+shift+t', command: 'editor.reopenClosed' },
  { key: 'ctrl+tab', command: 'editor.nextInGroup' },
  { key: 'ctrl+shift+tab', command: 'editor.previousInGroup' },
  { key: 'ctrl+pagedown', command: 'editor.nextInGroup' },
  { key: 'ctrl+pageup', command: 'editor.previousInGroup' },
  { key: 'mod+1', command: 'editor.focusGroup', args: 0 },
  { key: 'mod+2', command: 'editor.focusGroup', args: 1 },
  { key: 'mod+3', command: 'editor.focusGroup', args: 2 },
  { key: 'mod+k w', command: 'editor.closeGroup' },
  { key: 'mod+k mod+w', command: 'editor.closeAll' },
  { key: 'mod+k mod+t', command: 'workbench.pickTheme' },
  { key: 'mod+k mod+o', command: 'workspace.openFolder' },
  { key: 'mod+,', command: 'workbench.openSettings' },
  { key: 'mod+k mod+s', command: 'workbench.openKeybindings' },
  { key: 'mod+=', command: 'window.zoomIn' },
  { key: 'mod+shift+=', command: 'window.zoomIn' },
  { key: 'mod+-', command: 'window.zoomOut' },
  { key: 'mod+0', command: 'window.zoomReset' },
  { key: 'mod+r', command: 'window.reload', when: 'dev' },
  { key: 'mod+shift+i', command: 'window.toggleDevTools' },
  { key: 'mod+alt+n', command: 'chat.new' },
  { key: 'mod+i', command: 'ai.askSelection' },
  { key: 'ctrl+shift+`', command: 'terminal.new' },
  { key: 'mod+s', command: 'editor.save' },
  { key: 'mod+k s', command: 'editor.saveAll' },
  { key: 'mod+shift+v', command: 'markdown.showPreview' },
  { key: 'mod+k v', command: 'markdown.showPreviewToSide' },
  { key: 'mod+alt+r', command: 'file.revealInOs' },
]

const CODE_NAMES: Record<string, string> = {
  Backslash: '\\',
  IntlBackslash: '\\',
  Equal: '=',
  Minus: '-',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Semicolon: ';',
  Quote: "'",
  BracketLeft: '[',
  BracketRight: ']',
  Backquote: '`',
  Space: 'space',
  Tab: 'tab',
  Enter: 'enter',
  NumpadEnter: 'enter',
  Escape: 'escape',
  Backspace: 'backspace',
  Delete: 'delete',
  Insert: 'insert',
  Home: 'home',
  End: 'end',
  PageUp: 'pageup',
  PageDown: 'pagedown',
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  NumpadAdd: '=',
  NumpadSubtract: '-',
}

/** Клавиша по физическому положению (event.code), чтобы сочетания работали в русской раскладке. */
export function keyFromEvent(e: KeyboardEvent): string | null {
  const code = e.code
  if (/^(Control|Shift|Alt|Meta)(Left|Right)$/.test(code) || !code) return null
  let k: string
  if (/^Key[A-Z]$/.test(code)) k = code.slice(3).toLowerCase()
  else if (/^Digit\d$/.test(code)) k = code.slice(5)
  else if (/^Numpad\d$/.test(code)) k = code.slice(6)
  else if (/^F\d{1,2}$/.test(code)) k = code.toLowerCase()
  else k = CODE_NAMES[code] ?? code.toLowerCase()
  const mods = [e.ctrlKey && 'ctrl', e.shiftKey && 'shift', e.altKey && 'alt', e.metaKey && 'meta'].filter(Boolean)
  return [...mods, k].join('+')
}

/** порядок модификаторов — как у keyFromEvent: по нему сравниваются строки клавиш */
const MOD_ORDER = ['ctrl', 'shift', 'alt', 'meta'] as const
const MOD_ALIAS: Record<string, string> = { control: 'ctrl', option: 'alt', cmd: 'meta', command: 'meta', win: 'meta', super: 'meta' }

/**
 * Строка клавиш в виде keyFromEvent: `mod` → ⌘ (meta) в macOS и Ctrl в остальных, синонимы модификаторов, их порядок.
 * В Windows строки по умолчанию после этого — прежние (`ctrl+shift+p`).
 */
export function canonicalKey(key: string, o: OS = os()): string {
  return key
    .split(' ')
    .filter(Boolean)
    .map((part) => {
      const bits = part.toLowerCase().split('+')
      // клавиша «+» сама по себе: «ctrl++»
      const k = bits.length > 1 && bits[bits.length - 1] === '' ? (bits.splice(-2, 2), '+') : bits.pop()!
      const mods = new Set(bits.map((m) => (m === 'mod' ? (o === 'darwin' ? 'meta' : 'ctrl') : (MOD_ALIAS[m] ?? m))))
      return [...MOD_ORDER.filter((m) => mods.has(m)), k].join('+')
    })
    .join(' ')
}

/** Нажат ли «главный» модификатор: ⌘ в macOS, Ctrl в остальных (Ctrl+Enter / ⌘↩ и т. п. в полях ввода). */
export function isModKey(e: { ctrlKey: boolean; metaKey: boolean }, o: OS = os()): boolean {
  return o === 'darwin' ? e.metaKey : e.ctrlKey
}

const PRETTY: Record<string, string> = { ctrl: 'Ctrl', shift: 'Shift', alt: 'Alt', meta: 'Win', pageup: 'PgUp', pagedown: 'PgDn', escape: 'Esc', enter: 'Enter', tab: 'Tab', space: 'Space' }
/** macOS — значки, как в меню macOS (⌃⌥⇧⌘), без «+» */
const PRETTY_MAC: Record<string, string> = { ctrl: '⌃', alt: '⌥', shift: '⇧', meta: '⌘', enter: '↩', escape: 'Esc', tab: '⇥', space: 'Space', pageup: 'PgUp', pagedown: 'PgDn', backspace: '⌫', delete: '⌦', left: '←', right: '→', up: '↑', down: '↓' }
const MAC_ORDER = ['ctrl', 'alt', 'shift', 'meta']

export function formatKey(key: string, o: OS = os()): string {
  const canon = canonicalKey(key, o)
  if (o === 'darwin')
    return canon
      .split(' ')
      .map((part) => {
        const bits = part.split('+')
        const k = bits.length > 1 && bits[bits.length - 1] === '' ? (bits.splice(-2, 2), '+') : bits.pop()!
        const mods = MAC_ORDER.filter((m) => bits.includes(m)).map((m) => PRETTY_MAC[m])
        return mods.join('') + (PRETTY_MAC[k] ?? k.toUpperCase())
      })
      .join(' ')
  return canon
    .split(' ')
    .map((part) =>
      part
        .split('+')
        .map((p) => PRETTY[p] ?? (p.length === 1 ? p.toUpperCase() : p.toUpperCase()))
        .join('+'),
    )
    .join(' ')
}

export interface KeybindingContext {
  dev: boolean
  userBindings: () => Keybinding[]
  onChordPending: (first: string | null) => void
}

const defaultsByOs = new Map<OS, Keybinding[]>()

/** Привязки по умолчанию для ОС: `mod` подставлен, модификаторы — в порядке keyFromEvent. */
export function defaultKeybindings(o: OS = os()): Keybinding[] {
  let list = defaultsByOs.get(o)
  if (!list) {
    list = DEFAULT_KEYBINDINGS.map((b) => ({ ...b, key: canonicalKey(b.key, o) }))
    defaultsByOs.set(o, list)
  }
  return list
}

/** Итоговый список: пользовательское правило с командой '-id' убирает привязку по умолчанию (клавиши — в одном виде). */
export function effectiveBindings(user: Keybinding[], o: OS = os()): Keybinding[] {
  const own = user.map((b) => ({ ...b, key: canonicalKey(b.key, o) }))
  const removed = new Set(own.filter((b) => b.command.startsWith('-')).map((b) => `${b.key}|${b.command.slice(1)}`))
  const base = defaultKeybindings(o).filter((b) => !removed.has(`${b.key}|${b.command}`))
  return [...own.filter((b) => !b.command.startsWith('-')), ...base]
}

export function keybindingFor(commandId: string, user: Keybinding[] = []): string | undefined {
  return effectiveBindings(user).find((b) => b.command === commandId)?.key
}

/**
 * В терминале клавиши принадлежат оболочке (Ctrl+W, Ctrl+E, Ctrl+K, Ctrl+R… — её команды); приложению остаются
 * только сочетания, которые оболочке не нужны: палитра, переход по вкладкам, панели, масштаб, новый терминал.
 */
const TERMINAL_KEYS_RAW = [
  'f1',
  'mod+shift+p',
  'mod+p',
  'mod+b',
  'mod+alt+b',
  'mod+j',
  'mod+shift+f',
  'ctrl+tab',
  'ctrl+shift+tab',
  'ctrl+pagedown',
  'ctrl+pageup',
  'ctrl+f4',
  'mod+1',
  'mod+2',
  'mod+3',
  'ctrl+shift+`',
  'mod+=',
  'mod+shift+=',
  'mod+-',
  'mod+0',
  'mod+shift+i',
]

const terminalByOs = new Map<OS, Set<string>>()

/** Клавиши приложения в терминале для ОС (в macOS — ⌘: Ctrl-сочетания остаются оболочке). */
export function terminalKeys(o: OS = os()): Set<string> {
  let set = terminalByOs.get(o)
  if (!set) {
    set = new Set(TERMINAL_KEYS_RAW.map((k) => canonicalKey(k, o)))
    terminalByOs.set(o, set)
  }
  return set
}

/** Глобальный обработчик клавиш (фаза перехвата, раньше Monaco). */
export function installKeybindings(ctx: KeybindingContext): () => void {
  let pending: string | null = null
  let timer: number | undefined

  const clearPending = () => {
    pending = null
    window.clearTimeout(timer)
    ctx.onChordPending(null)
  }

  const onKey = (e: KeyboardEvent) => {
    const key = keyFromEvent(e)
    if (!key) return
    const bindings = effectiveBindings(ctx.userBindings()).filter((b) => b.when !== 'dev' || ctx.dev)
    const inMonaco = (e.target as HTMLElement | null)?.closest?.('.monaco-editor')
    if ((e.target as HTMLElement | null)?.closest?.('.terminal-view')) {
      // в терминале аккордов нет (Ctrl+K — команда оболочки), из привязок — только разрешённые клавиши
      if (pending) clearPending()
      const hit = terminalKeys().has(key) && bindings.find((b) => b.key === key && getCommand(b.command))
      if (hit) {
        e.preventDefault()
        e.stopPropagation()
        void executeCommand(hit.command, hit.args)
      }
      return
    }
    if (pending) {
      const full = `${pending} ${key}`
      clearPending()
      const hit = bindings.find((b) => b.key === full)
      if (hit) {
        e.preventDefault()
        e.stopPropagation()
        void executeCommand(hit.command, hit.args)
      }
      return
    }
    const direct = bindings.find((b) => b.key === key && getCommand(b.command))
    if (direct) {
      e.preventDefault()
      e.stopPropagation()
      void executeCommand(direct.command, direct.args)
      return
    }
    // начало аккорда: внутри Monaco Ctrl+K оставляем редактору (его аккорды комментирования и т.п.)
    if (!inMonaco && bindings.some((b) => b.key.startsWith(key + ' '))) {
      e.preventDefault()
      e.stopPropagation()
      pending = key
      ctx.onChordPending(key)
      timer = window.setTimeout(clearPending, 2500)
    }
  }
  window.addEventListener('keydown', onKey, true)
  return () => window.removeEventListener('keydown', onKey, true)
}

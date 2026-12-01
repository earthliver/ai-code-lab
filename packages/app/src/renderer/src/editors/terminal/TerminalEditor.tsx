import { useEffect, useRef } from 'react'
import { Terminal, type ITheme } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import '@xterm/xterm/css/xterm.css'
import { t } from '@efpat/shared/i18n'
import type { EditorProps } from '../registry'
import { invoke } from '../../ipc'
import { useApp } from '../../state/app'
import { tokensOf, type StyleId, type ThemeKind } from '../../theme/themes'
import { onTermData, onTermExit, onTermReconnect, termCall, type TermAttach, type TermInfo } from '../../terminal/client'
import { lockChat, unlockChat } from '../../remote/remoteControl'
import { isModKey } from '../../commands/keybindings'

export interface TerminalParams {
  /** id псевдотерминала в утилите terminal (вкладка подхватывает его после перезагрузки окна) */
  termId: string
  cwd?: string
  title?: string
  /** сеанс уже был — после перезапуска приложения начинается новый (процесс прежнего закрыт) */
  started?: boolean
  /**
   * вместо оболочки — Claude Code приложения (Remote Control, `remote/remoteControl.ts`); `remoteOf` — сессия чата,
   * отданная терминалу: пока процесс жив, чат в приложении не пишет
   */
  claude?: { args: string[]; remoteOf?: string }
}

// ANSI-цвета — как у терминала VS Code (Dark/Light Modern); фон, текст и курсор — из темы приложения
const ANSI_DARK = ['#000000', '#cd3131', '#0dbc79', '#e5e510', '#2472c8', '#bc3fbc', '#11a8cd', '#e5e5e5', '#666666', '#f14c4c', '#23d18b', '#f5f543', '#3b8eea', '#d670d6', '#29b8db', '#e5e5e5']
const ANSI_LIGHT = ['#000000', '#cd3131', '#00bc00', '#949800', '#0451a5', '#bc05bc', '#0598bc', '#555555', '#666666', '#cd3131', '#14ce14', '#b5ba00', '#0451a5', '#bc05bc', '#0598bc', '#a5a5a5']
const ANSI_KEYS = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white', 'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'] as const

function themeNow(): ITheme {
  const root = document.documentElement
  const kind = (root.dataset.theme === 'light' ? 'light' : 'dark') as ThemeKind
  const tk = tokensOf((root.dataset.style ?? 'modern') as StyleId, kind)
  const sel = /^#[0-9a-f]{6}$/i.test(tk.accent) ? `${tk.accent}55` : 'rgba(128,128,128,0.4)'
  const ansi = kind === 'light' ? ANSI_LIGHT : ANSI_DARK
  const theme: ITheme = { background: tk.bg, foreground: tk.fg, cursor: tk.accent, cursorAccent: tk.bg, selectionBackground: sel }
  ANSI_KEYS.forEach((k, i) => ((theme as Record<string, string>)[k] = ansi[i]!))
  return theme
}

const dim = (s: string) => `\r\n\x1b[2m${s}\x1b[0m\r\n`
const REMOTE_CHAT_DONE = () => t('[Remote Control завершён — чат снова продолжается в приложении]')

/**
 * Вкладка «Терминал»: xterm.js поверх псевдотерминала утилиты terminal. Вкладка не размонтируется, пока скрыта
 * (renderer: always) — экран и прокрутка остаются; после перезагрузки окна дорисовывает хвост вывода, после
 * перезапуска приложения — начинает новый сеанс в той же папке. Процесс завершился — Enter перезапускает.
 */
export function TerminalEditor({ params, api }: EditorProps<TerminalParams>) {
  const host = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = host.current
    if (!el) return
    const settings = useApp.getState().settings
    const font = getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim()
    const term = new Terminal({
      fontFamily: font || "'Cascadia Mono', Consolas, 'SF Mono', Menlo, monospace",
      fontSize: settings?.terminal.fontSize ?? 13,
      cursorBlink: true,
      scrollback: 10000,
      theme: themeNow(),
      allowProposedApi: false,
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.loadAddon(new WebLinksAddon((_e, uri) => void invoke('shell.openExternal', { url: uri })))
    term.open(el)
    const id = params.termId
    const program = params.claude
    const remoteOf = program?.remoteOf
    let exited = false
    let disposed = false
    // Remote Control чата после выхода заново не запускается: чат уже вернулся в приложение
    let final = false
    const hold = (on: boolean) => remoteOf && (on ? lockChat(remoteOf, id) : unlockChat(remoteOf, id))

    // Ctrl+C с выделением — копировать (без выделения уходит в оболочку как прерывание); Ctrl+V — вставить.
    // macOS: то же на ⌘C / ⌘V, а Ctrl+C всегда уходит оболочке
    term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown') return true
      const k = e.key.toLowerCase()
      if (isModKey(e) && !e.altKey && (k === 'c' || e.code === 'KeyC') && (e.shiftKey || term.hasSelection())) {
        if (term.hasSelection()) void navigator.clipboard.writeText(term.getSelection())
        term.clearSelection()
        return false
      }
      // вставку делает браузер (событие paste), xterm передаёт её оболочке
      if (isModKey(e) && !e.altKey && (k === 'v' || e.code === 'KeyV')) return false
      return true
    })

    const sendSize = () => void termCall('term.resize', { id, cols: term.cols, rows: term.rows }).catch(() => undefined)
    const refit = () => {
      if (!el.offsetParent) return // скрытая вкладка: размеров нет
      fit.fit()
    }
    term.onResize(sendSize)

    const setTitle = (shell: string) => {
      // у Remote Control подпись своя («Remote Control — папка»), её не меняем
      const title = program ? (params.title ?? shell) : shell
      if (title !== params.title || !params.started) {
        api.updateParameters({ title, started: true })
        api.setTitle(title)
      }
    }

    const start = async (restart: boolean) => {
      refit()
      try {
        const att = restart ? null : await termCall<TermAttach | null>('term.attach', { id })
        if (disposed) return
        if (att) {
          term.write(att.tail)
          exited = att.exited
          if (att.exited) {
            final = !!remoteOf
            term.write(dim(remoteOf ? REMOTE_CHAT_DONE() : t('[процесс завершён, код {code}] — Enter: запустить заново', { code: att.exitCode ?? '?' })))
          } else hold(true)
          setTitle(att.shell)
          return
        }
        // Remote Control закрылся вместе с приложением: сам заново не поднимается (чат мог уйти дальше в приложении)
        if (program && params.started && !restart) {
          exited = true
          final = !!remoteOf
          hold(false)
          term.write(
            dim(
              remoteOf
                ? t('Remote Control этого чата закрыт вместе с приложением — чат продолжается в приложении. Снова с телефона — кнопка «Remote» в шапке чата.')
                : t('Remote Control закрыт вместе с приложением — Enter: запустить снова'),
            ),
          )
          return
        }
        if (restart) await termCall('term.kill', { id }).catch(() => undefined)
        else if (params.started) term.write(dim(t('— новый сеанс: прежний процесс закрыт вместе с приложением —')))
        const info = await termCall<TermInfo>('term.create', {
          id,
          cwd: params.cwd,
          shell: useApp.getState().settings?.terminal.shell ?? 'auto',
          cols: term.cols,
          rows: term.rows,
          ...(program ? { claude: { args: program.args } } : {}),
        })
        if (disposed) return
        exited = false
        hold(true)
        setTitle(info.shell)
      } catch (e) {
        term.write(dim(t('Не удалось запустить терминал: {error}', { error: (e as Error).message })))
        exited = true
        final = !!remoteOf
        hold(false)
      }
    }

    term.onData((data) => {
      if (exited) {
        if (data === '\r' && !final) {
          term.reset()
          void start(true)
        }
        return
      }
      void termCall('term.write', { id, data }).catch(() => undefined)
    })
    const offData = onTermData((e) => {
      if (e.id === id) term.write(e.data)
    })
    const offExit = onTermExit((e) => {
      if (e.id !== id) return
      exited = true
      final = !!remoteOf
      hold(false)
      term.write(dim(remoteOf ? REMOTE_CHAT_DONE() : t('[процесс завершён, код {code}] — Enter: запустить заново', { code: e.exitCode })))
    })
    // утилита перезапустилась после сбоя — терминалов в ней больше нет
    const offReconnect = onTermReconnect(() => void start(false))

    const ro = new ResizeObserver(() => refit())
    ro.observe(el)
    const visible = api.onDidVisibilityChange((e) => {
      if (!e.isVisible) return
      requestAnimationFrame(() => {
        refit()
        term.focus()
      })
    })
    const active = api.onDidActiveChange((e) => e.isActive && term.focus())
    // тема и стиль приложения поменялись — перекрасить
    const mo = new MutationObserver(() => (term.options.theme = themeNow()))
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-style'] })
    const offSettings = useApp.subscribe((s, prev) => {
      const size = s.settings?.terminal.fontSize
      if (size && size !== prev.settings?.terminal.fontSize) {
        term.options.fontSize = size
        refit()
      }
    })

    void start(false).then(() => term.focus())
    return () => {
      disposed = true
      hold(false)
      offData()
      offExit()
      offReconnect()
      offSettings()
      ro.disconnect()
      mo.disconnect()
      visible.dispose()
      active.dispose()
      term.dispose()
    }
  }, [params.termId])

  return <div className="terminal-view" ref={host} onClick={() => host.current?.querySelector('textarea')?.focus()} />
}

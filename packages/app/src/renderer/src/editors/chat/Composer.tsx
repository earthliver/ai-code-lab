import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ContentImage, SlashCommandInfo, TranscriptBuilder } from '@efpat/shared/agent'
import { locale, t } from '@efpat/shared/i18n'
import { formatTokens, levelOf, pctUsed } from '@efpat/shared/statusFormat'
import { notify } from '../../state/notify'
import { useApp } from '../../state/app'
import { useAgent } from '../../agent/store'
import { useSkills } from '../../skills/store'
import { useQuickInput, type QuickItem } from '../../workbench/quickStore'
import { askText, confirm } from '../../workbench/Dialogs'
import { showContextMenu } from '../../workbench/ContextMenu'
import { commandLabel, executeCommand, getCommand } from '../../commands/registry'
import type { QuickButton } from '@efpat/shared/quickButtons'
import { buttonVisible, commandText, effectiveButtons } from '../../chat/quickButtons'
import { QuickIcon } from '../../chat/QuickIcon'
import { openQuickButtonsEditor } from '../../chat/QuickButtonsEditor'
import { basename, dirname } from '../../files/paths'
import { fileIndex, type FileIndex } from '../../files/fileIndex'

export interface CompactContext {
  usedTokens: number
  maxTokens: number
}

/**
 * Заполненность контекста для кнопки «Compact»: что прислал движок чата, иначе — что панель «Агент» посчитала по
 * журналу этой же сессии (транскрипт, который ещё не продолжали).
 */
export function useCompactContext(b: TranscriptBuilder | undefined, nativeId: string | null | undefined): CompactContext | null {
  const panel = useAgent((s) => (nativeId && s.data?.sessionId === nativeId ? s.data.context : null))
  if (b?.context) return { usedTokens: b.context.usedTokens, maxTokens: b.context.maxTokens }
  return panel ? { usedTokens: panel.usedTokens, maxTokens: panel.windowTokens } : null
}

/**
 * Команды «/» для поля ввода: что прислал агент (с описаниями — при рукопожатии, до первого сообщения), иначе имена
 * из init, а у агента Claude Code без открытой сессии (транскрипт, который ещё не продолжали) — скилы из каталога.
 */
export function useSlashCommands(b: TranscriptBuilder | undefined, claudeAgent: boolean): SlashCommandInfo[] {
  const skills = useSkills((s) => s.snap?.skills)
  const fromAgent = b?.commands ?? b?.session?.slashCommands.map((name) => ({ name }))
  return useMemo(() => {
    if (fromAgent?.length) return fromAgent
    if (!claudeAgent) return []
    return (skills ?? []).filter((k) => !k.modelOnly).map((k) => ({ name: k.name, description: k.description }))
  }, [fromAgent, claudeAgent, skills])
}

interface ComposerProps {
  running: boolean
  /** провайдер принимает картинки (у Grok и локальных моделей — нет) */
  images?: boolean
  /** команды «/» (useSlashCommands); пусто — кнопки «/» нет */
  commands: SlashCommandInfo[]
  /** агент Claude Code: кнопки поля ввода со скилами и командами (у остальных чатов — только запросы и действия) */
  agent?: boolean
  /** агент Claude Code: заполненность контекста для значка-пирога и кнопки /compact (null — ещё не известна) */
  compact?: { context: CompactContext | null; disabled?: boolean }
  history: string[]
  placeholder: string
  /** false (или обещание false) — отправка не состоялась, текст вернуть в поле */
  onSend: (text: string, images: ContentImage[]) => void | boolean | Promise<void | boolean>
  /** агент Claude Code: строка «!команда» выполняется в папке чата без модели (как в CLI), вывод — агенту со следующим сообщением */
  onBang?: (command: string) => Promise<unknown>
  /** «Отправить позже»: кнопка-часы; done() — сообщение отложено, поле очистить */
  onSchedule?: (text: string, anchor: HTMLElement, done: () => void) => void
  /** вставка из другой вкладки (карточка Jira, замечания ревью): новое n — дописать text в поле */
  insertSignal?: { text: string; n: number }
  onStop: () => void
  /** начальный текст (форк из истории, «повторить в новом чате») */
  initialText?: string
  /** курсор в поле при появлении (у транскрипта — нет: фокус остаётся в списке, откуда его открыли) */
  autoFocus?: boolean
  /** сменилось — поставить курсор в поле (просьба «Продолжить») */
  focusSignal?: number
  /** рабочая папка агента: её файлы предлагаются через @ (у чата без доступа к файлам — нет, и кнопки нет) */
  cwd?: string
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024

const sortedOf = new WeakMap<FileIndex, FileIndex['files']>()

/**
 * Сначала файлы самой папки, глубже — потом, скрытые (.claude, .git…) — в конце: без запроса список показывает
 * только первые строки.
 */
function shallowFirst(idx: FileIndex): FileIndex['files'] {
  let out = sortedOf.get(idx)
  if (!out) {
    out = idx.files
      .map((f) => {
        const parts = f.rel.split(/[\\/]/)
        return { f, hidden: parts.some((s) => s.startsWith('.')) ? 1 : 0, depth: parts.length }
      })
      .sort((a, b) => a.hidden - b.hidden || a.depth - b.depth || (a.f.rel < b.f.rel ? -1 : a.f.rel > b.f.rel ? 1 : 0))
      .map(({ f }) => f)
    sortedOf.set(idx, out)
  }
  return out
}

function readImage(file: File): Promise<ContentImage> {
  return new Promise((resolve, reject) => {
    if (file.size > MAX_IMAGE_BYTES) return reject(new Error(t('Картинка больше 5 МБ')))
    const r = new FileReader()
    r.onload = () => {
      const s = String(r.result)
      resolve({ mediaType: file.type || 'image/png', data: s.slice(s.indexOf(',') + 1) })
    }
    r.onerror = () => reject(r.error)
    r.readAsDataURL(file)
  })
}

/** Поле ввода чата: Enter — отправить, Shift+Enter — новая строка, Esc — остановить, ↑ — прошлый запрос. */
export function Composer({
  running,
  images: imagesAllowed = true,
  commands,
  agent,
  compact,
  history,
  placeholder,
  onSend,
  onBang,
  onSchedule,
  insertSignal,
  onStop,
  initialText,
  autoFocus = true,
  focusSignal,
  cwd,
}: ComposerProps) {
  const [text, setText] = useState(initialText ?? '')
  const [images, setImages] = useState<ContentImage[]>([])
  const [slashSel, setSlashSel] = useState(0)
  const [histPos, setHistPos] = useState(-1)
  const ta = useRef<HTMLTextAreaElement>(null)
  // Свёрнутое поле (просьба пользователя 25.11.2026: при открытии вкладки поле не должно занимать место кнопками):
  // пока в нём нет курсора, текста и картинок — две строки без ряда кнопок. «Стоп» у работающего агента остаётся.
  const [focused, setFocused] = useState(false)
  const collapsed = !focused && !text && images.length === 0

  // высота по содержимому; и при сворачивании-раскрытии тоже: у свёрнутого поля своя наименьшая высота, без
  // пересчёта раскрытое поле оставалось бы в две строки до первого набранного символа
  useLayoutEffect(() => {
    const el = ta.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 320)}px`
  }, [text, collapsed])

  // новая вкладка в первые кадры ещё в скрытом слое dockview (visibility: hidden), и focus() там не срабатывает (жалоба
  // в новом чате курсор был не в поле) — пробуем каждый кадр, пока поле не станет видно, но не дольше секунды
  useEffect(() => {
    if (!autoFocus) return
    let raf = 0
    let tries = 0
    // фокус в момент открытия — на кнопке «Новый чат» или в поле прошлого чата: с него поле фокус забирает
    const before = document.activeElement
    const tryFocus = () => {
      const el = ta.current
      if (!el) return
      // после открытия пользователь щёлкнул в другое поле (палитра, диалог) — не отбираем
      const active = document.activeElement
      if (tries > 0 && active && active !== document.body && active !== el && active !== before) return
      el.focus()
      if (document.activeElement !== el && ++tries < 60) raf = requestAnimationFrame(tryFocus)
    }
    tryFocus()
    return () => cancelAnimationFrame(raf)
  }, [])
  useEffect(() => {
    if (focusSignal) ta.current?.focus()
  }, [focusSignal])
  // вставка из другой вкладки — дописать к набранному; после пересоздания поля (key) прежнюю вставку не повторять
  const inserted = useRef(insertSignal?.n)
  useEffect(() => {
    if (!insertSignal || insertSignal.n === inserted.current) return
    inserted.current = insertSignal.n
    setText((cur) => (cur.trim() ? `${cur.replace(/\s+$/, '')}\n\n${insertSignal.text}` : insertSignal.text))
    setTimeout(() => ta.current?.focus(), 0)
  }, [insertSignal?.n])

  const slash = useMemo(() => {
    const m = /^\/([\w:.-]*)$/.exec(text)
    if (!m) return []
    const q = m[1]!.toLowerCase()
    return commands.filter((c) => c.name.toLowerCase().includes(q)).slice(0, 12)
  }, [text, commands])
  // кнопки поля ввода (Настройки → «Чат» → «Кнопки поля ввода»): скил или команда — только у агента и если он её знает
  const quickItems = useApp((s) => s.settings?.quickButtons.items)
  const commandNames = useMemo(() => commands.map((c) => c.name), [commands])
  const quick = useMemo(() => effectiveButtons(quickItems).filter((b) => buttonVisible(b, !!agent, commandNames)), [quickItems, agent, commandNames])
  // «Compact»: пирог заполняется по контексту, цвет — по порогам строки состояния (как шкала в панели «Агент»)
  const look = useApp((s) => s.settings?.statusBar)
  const ctx = compact?.context
  const ctxPct = ctx ? pctUsed(ctx.usedTokens, ctx.maxTokens) : 0
  const ctxLevel = ctx ? levelOf(ctxPct, look) : 'normal'
  const compactTitle = compact?.disabled
    ? t('Compact: сжимать пока нечего — в сессии ещё нет сообщений')
    : ctx
      ? t('Контекст: {used} из {total} ({percent}%). Щелчок — /compact: история сожмётся в краткую сводку', {
          used: formatTokens(ctx.usedTokens),
          total: formatTokens(ctx.maxTokens),
          percent: ctxPct.toLocaleString(locale()),
        })
      : t('Заполненность контекста появится после первого ответа. Щелчок — /compact: история сожмётся в краткую сводку')

  // режим «!» — только когда «!» набран клавишей в начале поля: вставленный текст, черновик и «повторить в новом
  // чате» по одному Enter как PowerShell не выполняются
  const [bangArmed, setBangArmed] = useState(false)
  const bangMode = !!onBang && bangArmed && text.startsWith('!')

  const send = () => {
    const body = text.trim()
    if (bangMode) {
      const command = body.slice(1).trim()
      if (!command) return
      void onBang!(command).catch((e: Error) => notify('error', e.message))
      setBangArmed(false)
      setText('')
      setHistPos(-1)
      return
    }
    if (!body && !images.length) return
    const sent = images
    void Promise.resolve(onSend(body, sent)).then((ok) => {
      // отправку отменили (например, «Отмена» в вопросе о живой сессии) — набранное не теряем
      if (ok !== false) return
      setText((cur) => cur || body)
      setImages((cur) => (cur.length ? cur : sent))
    })
    setText('')
    setImages([])
    setHistPos(-1)
  }

  // список открывается сразу, файлы подгружаются в нём («Загрузка…»): обход большой папки идёт секунды
  const pickFile = () => {
    if (!cwd) return
    const items = fileIndex(cwd).then(
      (idx) =>
        shallowFirst(idx).map((f) => ({
          id: f.path,
          label: basename(f.path),
          filterText: f.rel,
          description: dirname(f.rel) === f.rel || dirname(f.rel) === '.' ? '' : dirname(f.rel),
          icon: 'file',
          run: () => {
            // путь с пробелом — в кавычках, иначе упоминание оборвётся на пробеле
            const ref = /\s/.test(f.path) ? `@"${f.path}"` : `@${f.path}`
            setText((cur) => cur.replace(/@$/, '') + `${ref} `)
            setTimeout(() => ta.current?.focus(), 0)
          },
        })),
      (e: Error) => {
        useQuickInput.getState().hide()
        notify('error', t('Не удалось получить список файлов: {error}', { error: e.message }))
        return []
      },
    )
    useQuickInput.getState().showPick({ placeholder: t('Файл из {folder} для упоминания (@)', { folder: basename(cwd) || cwd }), items })
  }

  /** Команда в начало поля (заменяет уже набранную «/команду»); остальной текст остаётся её аргументами. */
  const insertCommand = (name: string) => {
    setText((cur) => `/${name} ${cur.replace(/^\/\S*\s*/, '')}`)
    setTimeout(() => {
      const el = ta.current
      el?.focus()
      el?.setSelectionRange(el.value.length, el.value.length)
    }, 0)
  }

  // все команды с описаниями и поиском: свои скилы — сверху, встроенные команды Claude Code — ниже
  const pickCommand = () => {
    const own = commands.filter((c) => !c.builtin)
    const items: QuickItem[] = [...own, ...commands.filter((c) => c.builtin)].map((c, i) => ({
      id: `${i}:${c.name}`,
      label: `/${c.name}`,
      filterText: `${c.name} ${c.description ?? ''}`,
      description: [c.argumentHint, c.description].filter(Boolean).join(' — '),
      icon: c.builtin ? 'terminal' : 'sparkle',
      group: c.builtin ? t('Команды Claude Code') : t('Скилы и команды'),
      run: () => insertCommand(c.name),
    }))
    useQuickInput.getState().showPick({ placeholder: t('Команда или скил (/)'), items })
  }

  /**
   * Кнопка поля ввода. Команда: сразу или окно с полем — что передать команде (`/compact оставь только про ретро`;
   * пустое поле и OK — без дополнения). Запрос: сразу или окно с текстом на правку. Действие приложения: сразу или
   * вопрос «выполнить?». «Отмена» — ничего. Набранное в поле ввода чата не трогаем; пока агент занят — встанет в очередь.
   */
  const runButton = async (b: QuickButton) => {
    const title = b.askTitle?.trim() || b.label
    // окно кнопки забирает курсор: вернуть его в поле, иначе поле свернётся под руками вместе с рядом кнопок
    const refocus = <T,>(v: T): T => {
      ta.current?.focus()
      return v
    }
    const sendText = (text: string) => void Promise.resolve(onSend(text, [])).catch((e: Error) => notify('error', e.message))
    if (b.action === 'command') {
      let extra = ''
      if (b.mode === 'ask') {
        const arg = refocus(await askText(title, b.askMessage?.trim() || t('Что добавить к команде /{name}? Пустое поле — без дополнения.', { name: b.command ?? '' }), '', t('Можно оставить пустым')))
        if (arg === null) return
        extra = arg
      }
      return sendText(commandText(b, extra))
    }
    if (b.action === 'prompt') {
      let body = b.text ?? ''
      if (b.mode === 'ask') {
        const v = refocus(await askText(title, b.askMessage?.trim() || t('Проверьте текст запроса — его можно поправить перед отправкой.'), body, '', { multiline: true }))
        if (v === null || !v.trim()) return
        body = v
      }
      return sendText(body.trim())
    }
    const cmd = b.appCommand ? getCommand(b.appCommand) : undefined
    if (!cmd) return notify('warning', t('Команды «{id}» в приложении нет — поправьте кнопку в настройках', { id: b.appCommand ?? '' }))
    if (b.mode === 'ask') {
      const r = await confirm(title, b.askMessage?.trim() || t('Выполнить «{label}»?', { label: commandLabel(cmd) }), [
        { id: 'run', label: t('Выполнить'), primary: true },
        { id: 'cancel', label: t('Отмена') },
      ])
      if (r !== 'run') return refocus(undefined)
    }
    void executeCommand(cmd.id)
  }
  const buttonTitle = (b: QuickButton): string => {
    const what =
      b.action === 'command'
        ? commandText(b)
        : b.action === 'prompt'
          ? t('Запрос: «{text}»', { text: (b.text ?? '').replace(/\s+/g, ' ').slice(0, 120) })
          : (() => {
              const c = b.appCommand ? getCommand(b.appCommand) : undefined
              return c ? commandLabel(c) : (b.appCommand ?? '')
            })()
    const how = b.mode === 'ask' ? t('откроется окно') : t('сразу')
    return `${b.label}: ${what} (${how})`
  }
  const quickMenu = (e: React.MouseEvent) =>
    showContextMenu(e, [{ label: t('Настроить кнопки…'), icon: 'settings-gear', run: openQuickButtonsEditor }])

  return (
    <div
      className={`composer${bangMode ? ' bang' : ''}${collapsed ? ' collapsed' : ''}${running ? ' running' : ''}`}
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        // окно ушло в фон — курсор остаётся в поле: не сворачиваем, иначе поле мигало бы при переключении окон
        if (!document.hasFocus()) return
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false)
      }}
    >
      {slash.length > 0 && (
        <div className="slash-menu">
          {slash.map((c, i) => (
            <div
              key={c.name}
              className={`slash-row${i === slashSel ? ' active' : ''}`}
              title={c.description}
              onMouseDown={(e) => {
                e.preventDefault()
                setText(`/${c.name} `)
              }}
            >
              /{c.name}
              {c.description && <span className="muted"> — {c.description}</span>}
            </div>
          ))}
        </div>
      )}
      {images.length > 0 && (
        <div className="composer-images">
          {images.map((img, i) => (
            <div key={i} className="composer-image">
              <img src={`data:${img.mediaType};base64,${img.data}`} alt="" />
              <button className="icon-btn" title={t('Убрать')} onClick={() => setImages((l) => l.filter((_, k) => k !== i))}>
                <i className="codicon codicon-close" />
              </button>
            </div>
          ))}
        </div>
      )}
      <textarea
        ref={ta}
        className="composer-input"
        rows={1}
        value={text}
        placeholder={placeholder}
        onChange={(e) => {
          const v = e.target.value
          setText(v)
          if (!v.startsWith('!')) setBangArmed(false)
          setSlashSel(0)
          if (cwd && v.endsWith('@') && (v.length === 1 || /\s@$/.test(v))) pickFile()
        }}
        onPaste={(e) => {
          const files = [...e.clipboardData.items].filter((it) => it.type.startsWith('image/')).map((it) => it.getAsFile()).filter(Boolean) as File[]
          if (!files.length) return
          e.preventDefault()
          if (!imagesAllowed) return void notify('warning', t('Этот провайдер не принимает картинки'))
          void Promise.all(files.map(readImage))
            .then((imgs) => setImages((l) => [...l, ...imgs]))
            .catch((err: Error) => notify('warning', err.message))
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === '!' && onBang && e.currentTarget.selectionStart === 0 && !text.startsWith('!')) setBangArmed(true)
          if (slash.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault()
            setSlashSel((s) => (s + (e.key === 'ArrowDown' ? 1 : -1) + slash.length) % slash.length)
            return
          }
          if (slash.length && (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && text.trim() === `/${text.trim().slice(1)}` && !text.includes(' ')))) {
            if (e.key === 'Tab' || slash[slashSel]!.name !== text.slice(1)) {
              e.preventDefault()
              setText(`/${slash[slashSel]!.name} `)
              return
            }
          }
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            send()
          } else if (e.key === 'Escape' && running) {
            e.preventDefault()
            onStop()
          } else if (e.key === 'ArrowUp' && !text && history.length) {
            e.preventDefault()
            const pos = Math.min(history.length - 1, histPos + 1)
            setHistPos(pos)
            setText(history[history.length - 1 - pos]!)
          } else if (e.key === 'ArrowDown' && histPos >= 0 && !e.shiftKey) {
            const pos = histPos - 1
            setHistPos(pos)
            setText(pos >= 0 ? history[history.length - 1 - pos]! : '')
          }
        }}
      />
      {collapsed && running && (
        // нажатие не должно переводить фокус в поле: оно раскрылось бы и убрало эту кнопку раньше, чем дойдёт щелчок.
        // По той же причине кнопка вне обхода Tab: с клавиатуры входят в поле, там «Стоп» в ряду кнопок и Esc
        <button className="btn small composer-stop-mini" tabIndex={-1} onMouseDown={(e) => e.preventDefault()} onClick={onStop} title={t('Остановить (Esc)')}>
          <i className="codicon codicon-debug-stop" /> {t('Стоп')}
        </button>
      )}
      <div className="composer-bar">
        {cwd && (
          <button className="icon-btn" title={t('Упомянуть файл (@)')} onClick={pickFile}>
            <i className="codicon codicon-mention" />
          </button>
        )}
        {commands.length > 0 && (
          <button className="icon-btn composer-slash" title={t('Команды и скилы (/)')} onClick={pickCommand}>
            <span aria-hidden>/</span>
          </button>
        )}
        {quick.map((b) => {
          const pie = b.icon === 'pie'
          const isCompact = b.action === 'command' && b.command === 'compact'
          const cls = [
            'chip-btn composer-quick',
            b.command === 'handoff' && b.action === 'command' ? 'composer-handoff' : '',
            isCompact ? 'composer-compact' : '',
            pie ? ctxLevel : '',
          ]
            .filter(Boolean)
            .join(' ')
          return (
            <button
              key={b.id}
              className={cls}
              data-quick={b.id}
              title={isCompact || pie ? `${buttonTitle(b)}. ${compactTitle}` : buttonTitle(b)}
              disabled={isCompact && compact?.disabled}
              onClick={() => void runButton(b)}
              onContextMenu={quickMenu}
            >
              <QuickIcon icon={b.icon} pct={ctxPct} known={!!ctx} /> {b.label}
            </button>
          )
        })}
        {(agent || quick.length > 0) && (
          <button className="icon-btn composer-quick-edit" title={t('Настроить кнопки поля ввода')} onClick={openQuickButtonsEditor}>
            <i className="codicon codicon-settings" />
          </button>
        )}
        <span className="muted small composer-hint">
          {bangMode
            ? t('! — команда PowerShell в папке чата, без модели; вывод агент увидит со следующим сообщением')
            : running
              ? t('Enter — отправить · Shift+Enter — новая строка · Esc — остановить')
              : t('Enter — отправить · Shift+Enter — новая строка')}
        </span>
        <div className="spacer" />
        {running && (
          <button className="btn small" onClick={onStop} title={t('Остановить (Esc)')}>
            <i className="codicon codicon-debug-stop" /> {t('Стоп')}
          </button>
        )}
        {bangMode ? (
          <button className="btn small primary" disabled={!text.slice(1).trim()} onClick={send} title={t('Выполнить в папке чата (Enter)')}>
            <i className="codicon codicon-terminal" /> {t('Выполнить')}
          </button>
        ) : (
          <>
          {onSchedule && (
            // картинки не откладываются: отложенное хранится в параметрах вкладки
            <button
              className="icon-btn composer-schedule"
              disabled={!text.trim() || images.length > 0}
              title={images.length ? t('Отправить позже — без картинок: их не отложить') : t('Отправить позже…')}
              onClick={(e) => {
                const body = text.trim()
                onSchedule(body, e.currentTarget, () => {
                  setText((cur) => (cur.trim() === body ? '' : cur))
                  setHistPos(-1)
                })
              }}
            >
              <i className="codicon codicon-clock" />
            </button>
          )}
          <button className="btn small primary" disabled={!text.trim() && !images.length} onClick={send} title={running ? t('Сообщение встанет в очередь') : t('Отправить (Enter)')}>
            <i className="codicon codicon-send" /> {running ? t('В очередь') : t('Отправить')}
          </button>
          </>
        )}
      </div>
    </div>
  )
}

import DOMPurify from 'dompurify'
import { t } from '@efpat/shared/i18n'
import { notify } from '../state/notify'
import { confirm } from '../workbench/Dialogs'
import { familyOf, type CodeRunner, type ShellFamily, type ShellId } from './codeRun'
import { loadMonaco } from '../monaco/loader'
import { adaptMermaidSvg, cssColor, mermaidAuthorColors, mermaidNaturalSize } from './diagramColors'

let mermaidSeq = 0

/**
 * Кнопка «Копировать» в углу блока кода: текст берётся до подсветки, после щелчка — галочка на полторы секунды.
 * Блок оборачивается в `.code-block`: у `pre` своя горизонтальная прокрутка, и кнопка внутри него уезжала бы вместе
 * с длинной строкой.
 */
function addCopyButton(code: HTMLElement, runner?: CodeRunner): void {
  const pre = code.parentElement
  if (!pre || pre.parentElement?.classList.contains('code-block')) return
  const text = code.textContent ?? ''
  const btn = document.createElement('button')
  btn.className = 'icon-btn code-copy'
  btn.title = t('Копировать')
  btn.innerHTML = '<i class="codicon codicon-copy"></i>'
  btn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    void navigator.clipboard.writeText(text).then(
      () => {
        btn.title = t('Скопировано')
        btn.innerHTML = '<i class="codicon codicon-check"></i>'
        setTimeout(() => {
          btn.title = t('Копировать')
          btn.innerHTML = '<i class="codicon codicon-copy"></i>'
        }, 1500)
      },
      () => undefined,
    )
  })
  const wrap = document.createElement('div')
  wrap.className = 'code-block'
  pre.replaceWith(wrap)
  wrap.append(pre, btn)
  const lang = /language-([\w+-]+)/.exec(code.className)?.[1]?.toLowerCase() ?? ''
  const family = familyOf(lang)
  const shell = family && runner?.shellFor(family)
  if (runner && family && shell && text.trim()) wrap.insertBefore(runBar(lang, family, shell, text, runner), pre)
}
// символ, который на экране выглядит не так, как его прочтёт PowerShell: управляющие (кроме табуляции и перевода строки),
// форматирующие, разделители строк и абзацев, пробелы кроме обычного, неназначенные и частные, заполнители хангыля
const HIDDEN_CHAR = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Co}\p{Cn}\p{Mn}\u115f\u1160\u2800\u3164\uffa0]/u
// хвост за длинной полосой пробелов: в блоке с прокруткой его не видно, пока не прокрутишь
const HIDDEN_TAIL = /[ \t]{20,}\S/
// строка длиннее — конец может уйти за край блока: сначала окно с командой целиком
const LONG_LINE = 160

/** Почему блок нельзя выполнить одним щелчком; можно — null. */
export function hiddenInCommand(text: string): string | null {
  for (const ch of text) {
    if (ch === '\t' || ch === '\n') continue
    if (HIDDEN_CHAR.test(ch) || (/\s/u.test(ch) && ch !== ' '))
      return t('В блоке есть невидимые символы — на экране команда выглядит не так, как выполнится. Не запускаю: скопируйте её и проверьте.')
  }
  if (text.split('\n').some((line) => HIDDEN_TAIL.test(line)))
    return t('В строке блока после длинного ряда пробелов есть продолжение — его не видно без прокрутки. Не запускаю: скопируйте команду и проверьте.')
  return null
}

/**
 * Строка над блоком кода в ответе агента (как в приложении Claude): язык, выбор консоли из
 * найденных на машине и ▶ — выполнить текст блока тем же путём, что «!» в поле ввода. Своя консоль у языка: PowerShell —
 * семёрка, если есть, bash — Git Bash, cmd — cmd; выбор запоминается для языка. Выполняется ровно то, что видно в блоке:
 * с невидимыми символами — отказ, строка длиннее 160 символов — сначала окно с командой целиком.
 */
function runBar(lang: string, family: ShellFamily, initial: ShellId, text: string, runner: CodeRunner): HTMLDivElement {
  const bar = document.createElement('div')
  bar.className = 'code-run-bar'
  const label = document.createElement('span')
  label.className = 'code-lang'
  label.textContent = lang
  const select = document.createElement('select')
  select.className = 'code-shell'
  select.title = t('Консоль, в которой выполнится блок; выбор запоминается для этого языка')
  select.setAttribute('aria-label', t('Консоль'))
  for (const s of runner.shells) select.append(new Option(s.label, s.id, false, s.id === initial))
  select.addEventListener('change', () => runner.remember(family, select.value as ShellId))
  const btn = document.createElement('button')
  btn.className = 'icon-btn code-run'
  btn.title = t('Выполнить в выбранной консоли, как команду «!»; вывод уйдёт агенту со следующим сообщением')
  btn.innerHTML = '<i class="codicon codicon-play"></i>'
  btn.addEventListener('click', async (e) => {
    e.preventDefault()
    e.stopPropagation()
    // только настоящий щелчок: программный click() из чужого кода команду не запустит
    if (btn.disabled || !e.isTrusted) return
    const command = text.replace(/\r\n/g, '\n').replace(/\s+$/, '')
    const why = hiddenInCommand(command)
    if (why) {
      notify('warning', why)
      return
    }
    // пока команда идёт (до 10 минут), второй щелчок не запускает её ещё раз
    btn.disabled = true
    select.disabled = true
    const release = () => {
      btn.disabled = false
      select.disabled = false
      btn.innerHTML = '<i class="codicon codicon-play"></i>'
    }
    if (command.split('\n').some((line) => line.length > LONG_LINE)) {
      const answer = await confirm(
        t('Выполнить команду?'),
        t('В команде есть строка длиннее {n} символов — её конец может быть не виден в блоке. Проверьте команду целиком.', { n: LONG_LINE }),
        [
          { id: 'run', label: t('Выполнить'), primary: true },
          { id: 'cancel', label: t('Отмена') },
        ],
        'cancel',
        // целиком: выполнится ровно то, что здесь видно (окно прокручивается и переносит строки)
        command,
        { detailCode: true },
      )
      if (answer !== 'run') return release()
    }
    btn.innerHTML = '<i class="codicon codicon-loading codicon-modifier-spin"></i>'
    void runner.run(command, select.value as ShellId).finally(release)
  })
  bar.append(label, select, btn)
  return bar
}

/** Язык блока, который рисуется схемой: Mermaid встроен в сборку, PlantUML — `markdown/plantuml.ts`. */
const DIAGRAMS: Record<string, 'mermaid' | 'plantuml'> = { mermaid: 'mermaid', plantuml: 'plantuml', puml: 'plantuml' }
const diagramOf = (code: HTMLElement) => DIAGRAMS[/language-([\w+-]+)/.exec(code.className)?.[1]?.toLowerCase() ?? '']
const KIND_LABEL = { mermaid: 'Mermaid', plantuml: 'PlantUML' }

// SVG PlantUML строит движок из текста модели или файла: своя копия DOMPurify с профилем SVG (без скриптов,
// обработчиков и foreignObject); хуки markdown/render.ts сюда не доходят
const svgPurify = DOMPurify()
const cleanSvg = (svg: string) => svgPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true } })

function barButton(icon: string, title: string, label?: string): HTMLButtonElement {
  const b = document.createElement('button')
  b.type = 'button'
  b.className = 'btn small diagram-btn'
  b.title = title
  const i = document.createElement('i')
  i.className = `codicon codicon-${icon}`
  b.append(i)
  if (label) b.append(document.createTextNode(` ${label}`))
  return b
}

/**
 * Схема вместо блока кода: рисунок, под ним — «Код» (показать текст схемы) и «Копировать код» (просьба пользователя
 * 18.11.2026: видеть и схему, и её текст). Строки исходника блока переходят на схему (выделение → строки файла).
 */
function diagramBlock(code: HTMLElement, kind: 'mermaid' | 'plantuml', svg: string): void {
  const text = code.textContent ?? ''
  const holder = document.createElement('div')
  holder.className = `diagram ${kind}-diagram`
  for (const a of ['data-line', 'data-line-end']) {
    const v = code.getAttribute(a)
    if (v) holder.setAttribute(a, v)
  }
  const view = document.createElement('div')
  view.className = 'diagram-view'
  view.innerHTML = svg
  const pre = document.createElement('pre')
  pre.className = 'diagram-code'
  pre.hidden = true
  const src = document.createElement('code')
  src.textContent = text
  pre.append(src)
  const bar = document.createElement('div')
  bar.className = 'diagram-bar'
  const label = document.createElement('span')
  label.className = 'diagram-kind'
  label.textContent = KIND_LABEL[kind]
  const toggle = barButton('code', t('Код схемы'), t('Код'))
  toggle.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    pre.hidden = !pre.hidden
    toggle.classList.toggle('primary', !pre.hidden)
  })
  const copy = barButton('copy', t('Копировать код'))
  copy.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    void navigator.clipboard.writeText(text).then(
      () => {
        copy.title = t('Скопировано')
        copy.firstElementChild!.className = 'codicon codicon-check'
        setTimeout(() => {
          copy.title = t('Копировать код')
          copy.firstElementChild!.className = 'codicon codicon-copy'
        }, 1500)
      },
      () => undefined,
    )
  })
  bar.append(label, toggle, copy)
  holder.append(view, bar, pre)
  code.parentElement?.replaceWith(holder)
}

/** Схема не построилась: блок кода остаётся (с «Копировать»), под ним — причина словами, а не подсказкой. */
function diagramFailed(code: HTMLElement, kind: 'mermaid' | 'plantuml', e: unknown): void {
  addCopyButton(code)
  const box = code.parentElement?.parentElement?.classList.contains('code-block') ? code.parentElement.parentElement : code.parentElement
  if (!box) return
  box.classList.add('diagram-failed')
  const message = String((e as Error)?.message ?? e).replace(/\s+/g, ' ').trim()
  // ошибка PlantUML с номером строки (PlantUmlSyntaxError; модуль грузится лениво, поэтому без instanceof)
  const line = (e as { line?: unknown })?.line
  const reason = typeof line === 'number' ? t('строка {n}: {reason}', { n: line, reason: message }) : message
  const note = document.createElement('div')
  note.className = 'diagram-error'
  note.textContent = t('Схема {kind} не построена: {reason}', { kind: KIND_LABEL[kind], reason: reason.length > 300 ? `${reason.slice(0, 300)}…` : reason })
  box.after(note)
}

/** Подсветка блоков кода той же Monaco (одинаковые цвета с редактором), кнопка «Копировать» и схемы Mermaid и PlantUML. */
export async function enhance(root: HTMLElement, themeKind: 'dark' | 'light', runner?: CodeRunner): Promise<void> {
  const blocks = [...root.querySelectorAll<HTMLElement>('pre > code')]
  if (!blocks.length) return
  const mermaidBlocks = blocks.filter((b) => diagramOf(b) === 'mermaid')
  const plantBlocks = blocks.filter((b) => diagramOf(b) === 'plantuml')
  const codeBlocks = blocks.filter((b) => !diagramOf(b))
  codeBlocks.forEach((b) => addCopyButton(b, runner))
  if (codeBlocks.length) {
    const monaco = await loadMonaco()
    for (const b of codeBlocks) {
      const lang = /language-([\w+-]+)/.exec(b.className)?.[1] ?? 'plaintext'
      const map: Record<string, string> = { py: 'python', ts: 'typescript', js: 'javascript', ps1: 'powershell', sh: 'shell', bash: 'shell', yml: 'yaml', cs: 'csharp', kt: 'kotlin' }
      try {
        b.innerHTML = await monaco.editor.colorize(b.textContent ?? '', map[lang] ?? lang, { tabSize: 4 })
      } catch {
        // неизвестный язык — оставляем как есть
      }
    }
  }
  if (mermaidBlocks.length) {
    const { default: mermaid } = await import('mermaid')
    const dark = themeKind === 'dark'
    // в тёмной теме схема не переключает тему сама (%%{init: {'theme': 'base', …}}%% или config в шапке давали белые
    // блоки в тёмном окне): ключи темы — в secure, Mermaid вырезает их из директив схемы. В светлой — как задал автор.
    const secure = [...(mermaid.mermaidAPI.defaultConfig.secure ?? []), ...(dark ? ['theme', 'themeVariables', 'themeCSS', 'darkMode'] : [])]
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: dark ? 'dark' : 'default', secure })
    for (const b of mermaidBlocks) {
      try {
        const src = b.textContent ?? ''
        const { svg } = await mermaid.render(`efpat-mermaid-${++mermaidSeq}`, src)
        const sized = mermaidNaturalSize(svg)
        diagramBlock(b, 'mermaid', dark ? adaptMermaidSvg(sized, mermaidAuthorColors(src, cssColor), cssColor) : sized)
      } catch (e) {
        diagramFailed(b, 'mermaid', e)
      }
    }
  }
  if (plantBlocks.length) {
    const { renderPlantUml } = await import('./plantuml')
    for (const b of plantBlocks) {
      try {
        diagramBlock(b, 'plantuml', cleanSvg(await renderPlantUml(b.textContent ?? '', themeKind === 'dark')))
      } catch (e) {
        diagramFailed(b, 'plantuml', e)
      }
    }
  }
}

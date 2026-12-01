// «Спросить ИИ о выделенном» в Monaco: источник выделения вкладки, пункты контекстного меню (общий и быстрое меню —
// раздел «Общие» редактора запросов) и кнопка у выделения.
import type { editor } from 'monaco-editor/editor'
import { t } from '@efpat/shared/i18n'
import type { loadMonaco } from '../monaco/loader'
import { executeCommand } from '../commands/registry'
import { useApp } from '../state/app'
import { moduleOn } from '../modules/registry'
import type { MonacoSelectionSource } from '../editors/selectionPort'
import type { TextSelection } from './prompt'
import { registerSelectionSource } from './registry'
import { askAboutSelection } from './ask'
import { quickPresets, relativeTo, workspaceRootOf } from './custom'
import { formatKey } from '../commands/keybindings'

type Monaco = Awaited<ReturnType<typeof loadMonaco>>
type IDisposable = { dispose(): void }

/** Файл в Monaco — описание порта ядра (editors/selectionPort.ts). */
export type AskSource = MonacoSelectionSource

/** Выделение редактора: основное (мультикурсор не в счёт); строка с курсором в начале следующей — не в выделении. */
export function selectionOf(ed: editor.ICodeEditor, src: AskSource): TextSelection | null {
  const model = ed.getModel()
  const sel = ed.getSelection()
  if (!model || !sel || sel.isEmpty()) return null
  const endLine = sel.endColumn === 1 && sel.endLineNumber > sel.startLineNumber ? sel.endLineNumber - 1 : sel.endLineNumber
  return {
    path: src.path,
    startLine: sel.startLineNumber,
    endLine,
    text: model.getValueInRange(sel),
    language: model.getLanguageId(),
    dirty: src.dirty(),
    kind: src.kind ?? 'code',
    ...(src.readOnly ? { readOnly: true } : {}),
    ...(src.version ? { version: src.version } : {}),
    ...(src.server ? { server: true } : {}),
  }
}

/** Кнопка «✨ Спросить ИИ» (общая разметка для Monaco и просмотра Markdown). */
export function askButton(): HTMLButtonElement {
  const b = document.createElement('button')
  b.className = 'ask-ai-btn'
  b.type = 'button'
  b.title = t('Спросить ИИ о выделенном ({key})', { key: formatKey('mod+i') })
  const icon = document.createElement('i')
  icon.className = 'codicon codicon-sparkle'
  const label = document.createElement('span')
  label.textContent = t('Спросить ИИ')
  const kbd = document.createElement('span')
  kbd.className = 'ask-ai-kbd'
  kbd.textContent = formatKey('mod+i')
  b.append(icon, label, kbd)
  // нажатие не уводит фокус и не снимает выделение
  b.addEventListener('mousedown', (e) => e.preventDefault())
  b.addEventListener('click', () => void executeCommand('ai.askSelection'))
  return b
}

const buttonOn = () => useApp.getState().settings?.editor.selectionAiButton !== false

/**
 * Подключить «Спросить ИИ» к редактору вкладки `panelId`: источник выделения, пункт меню правой кнопки и кнопка над
 * выделением (появляется, когда выделение устоялось, — 300 мс без изменений; пропадает при вводе и снятии).
 */
export function attachAsk(monaco: Monaco, ed: editor.IStandaloneCodeEditor, panelId: string, src: AskSource): IDisposable {
  // модуль включают и выключают на ходу — меню, кнопка и источник выделения появляются и пропадают вместе с ним
  let live: IDisposable | null = null
  const apply = () => {
    const on = moduleOn('selection')
    if (on && !live) live = attachNow(monaco, ed, panelId, src)
    else if (!on && live) {
      live.dispose()
      live = null
    }
  }
  apply()
  const unsubscribe = useApp.subscribe((st, prev) => {
    if (st.settings?.modules !== prev.settings?.modules) apply()
  })
  return {
    dispose: () => {
      unsubscribe()
      live?.dispose()
    },
  }
}

function attachNow(monaco: Monaco, ed: editor.IStandaloneCodeEditor, panelId: string, src: AskSource): IDisposable {
  const subs: IDisposable[] = []
  const off = registerSelectionSource(panelId, () => selectionOf(ed, src))
  subs.push({ dispose: off })
  subs.push(
    ed.addAction({
      id: 'efpat.askSelection',
      label: t('Спросить ИИ о выделенном…'),
      contextMenuGroupId: '0_efpat',
      contextMenuOrder: 0,
      precondition: 'editorHasSelection',
      run: () => void executeCommand('ai.askSelection'),
    }),
  )
  // быстрое меню: пункты раздела «Общие» сразу под общим пунктом; меню правят в редакторе запросов — пересобрать
  let quick: IDisposable[] = []
  const buildQuick = () => {
    quick.forEach((d) => d.dispose())
    // файла с сервера на диске нет: запросы, которым агент читает весь документ, не к месту
    const presets = quickPresets(relativeTo(workspaceRootOf(src.path), src.path)).filter((p) => !src.server || !p.needsFile)
    quick = presets.map((p, i) =>
      ed.addAction({
        id: `efpat.quick.${p.id}`,
        label: p.label,
        contextMenuGroupId: '0_efpat',
        contextMenuOrder: i + 1,
        precondition: 'editorHasSelection',
        run: () => askAboutSelection(selectionOf(ed, src), p),
      }),
    )
  }
  buildQuick()
  const unsubscribe = useApp.subscribe((st, prev) => {
    if (st.settings?.prompts !== prev.settings?.prompts || st.workspace?.folders !== prev.workspace?.folders) buildQuick()
  })
  subs.push({
    dispose: () => {
      unsubscribe()
      quick.forEach((d) => d.dispose())
    },
  })
  const node = askButton()
  let at: { lineNumber: number; column: number } | null = null
  const widget: editor.IContentWidget = {
    getId: () => 'efpat.askAi',
    getDomNode: () => node,
    getPosition: () =>
      at
        ? {
            position: at,
            preference: [monaco.editor.ContentWidgetPositionPreference.ABOVE, monaco.editor.ContentWidgetPositionPreference.BELOW],
          }
        : null,
  }
  ed.addContentWidget(widget)
  let timer: number | undefined
  const place = (pos: typeof at) => {
    at = pos
    ed.layoutContentWidget(widget)
  }
  subs.push(
    ed.onDidChangeCursorSelection(() => {
      window.clearTimeout(timer)
      if (at) place(null)
      timer = window.setTimeout(() => {
        const sel = ed.getSelection()
        if (!buttonOn() || !sel || sel.isEmpty() || !ed.hasTextFocus()) return
        place({ lineNumber: sel.startLineNumber, column: sel.startColumn })
      }, 300)
    }),
  )
  subs.push(ed.onDidBlurEditorWidget(() => place(null)))
  subs.push({
    dispose: () => {
      window.clearTimeout(timer)
      ed.removeContentWidget(widget)
    },
  })
  return { dispose: () => subs.forEach((s) => s.dispose()) }
}

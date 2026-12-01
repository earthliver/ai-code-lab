import { useEffect, useRef } from 'react'
import type { editor } from 'monaco-editor/editor'
import { editorFontFamily, ensureEditorFont, loadMonaco, monacoThemeName } from '../../monaco/loader'
import { useApp } from '../../state/app'
import { useActiveEditor } from '../../state/activeEditor'
import type { Doc } from '../../files/documents'
import { isDirty, subscribeDoc } from '../../files/documents'
import { getDockApi, useEditorState } from '../registry'
import { onRevealLine, pathKey, takePendingLine } from './reveal'
import { attachSelection } from '../selectionPort'

export function editorOptions(s: ReturnType<typeof useApp.getState>['settings']): editor.IEditorOptions & editor.IGlobalEditorOptions {
  const e = s?.editor
  return {
    // по умолчанию — моноширинный шрифт стиля; свой шрифт из настроек главнее
    fontFamily: editorFontFamily(e?.fontFamily),
    fontSize: e?.fontSize,
    tabSize: e?.tabSize,
    wordWrap: e?.wordWrap,
    minimap: { enabled: e?.minimap ?? true },
    renderWhitespace: e?.renderWhitespace,
    fontLigatures: true,
    smoothScrolling: true,
    scrollBeyondLastLine: false,
    stickyScroll: { enabled: true },
    bracketPairColorization: { enabled: true },
    unicodeHighlight: { ambiguousCharacters: false },
  }
}

/** Monaco поверх общей модели документа. Модель живёт в documents.ts, редактор — на вкладку. */
export function CodeView({ doc, panelId, readOnly }: { doc: Doc; panelId: string; readOnly?: boolean }) {
  const host = useRef<HTMLDivElement>(null)
  const ref = useRef<editor.IStandaloneCodeEditor | null>(null)
  const themeId = useApp((s) => s.themeId)
  const settings = useApp((s) => s.settings)

  useEffect(() => {
    let disposed = false
    const subs: { dispose(): void }[] = []
    void loadMonaco().then((monaco) => {
      if (disposed || !host.current) return
      const ed = monaco.editor.create(host.current, {
        model: doc.model,
        theme: monacoThemeName(useApp.getState().themeId),
        automaticLayout: true,
        readOnly: readOnly || doc.readOnly,
        ...editorOptions(useApp.getState().settings),
      })
      ensureEditorFont(monaco, editorFontFamily(useApp.getState().settings?.editor.fontFamily))
      ref.current = ed
      // «Спросить ИИ о выделенном»: меню правой кнопки, Ctrl+I, кнопка у выделения
      subs.push(attachSelection(monaco, ed, panelId, { path: doc.path, dirty: () => isDirty(doc), readOnly: !!(readOnly || doc.readOnly) }))
      // переход к строке (пункт плана): ждал создания редактора или пришёл позже
      const reveal = (line: number) => {
        ed.revealLineInCenter(line)
        ed.setPosition({ lineNumber: line, column: 1 })
      }
      const first = takePendingLine(doc.path)
      if (first) reveal(first)
      const myKey = pathKey(doc.path)
      const offReveal = onRevealLine((key, line) => {
        if (key !== myKey) return
        takePendingLine(doc.path)
        reveal(line)
      })
      subs.push({ dispose: offReveal })
      const publish = () => {
        const pos = ed.getPosition()
        const sel = ed.getSelection()
        const opts = doc.model.getOptions()
        useActiveEditor.getState().set({
          panelId,
          path: doc.path,
          line: pos?.lineNumber ?? 1,
          column: pos?.column ?? 1,
          selected: sel ? doc.model.getValueInRange(sel).length : 0,
          encoding: doc.encoding,
          eol: doc.eol,
          language: doc.model.getLanguageId(),
          tabSize: opts.tabSize,
          insertSpaces: opts.insertSpaces,
          readOnly: !!(readOnly || doc.readOnly),
        })
      }
      subs.push(ed.onDidFocusEditorText(publish))
      subs.push(
        ed.onDidChangeCursorSelection(() => {
          if (useActiveEditor.getState().info?.panelId === panelId) publish()
        }),
      )
      // вкладка снова стала активной — фокус и сведения для строки состояния
      const dock = getDockApi()
      if (dock)
        subs.push(
          dock.onDidActivePanelChange((e) => {
            if (e.panel?.id === panelId) {
              ed.focus()
              publish()
            }
          }),
        )
      if (!dock || dock.activePanel?.id === panelId) {
        ed.focus()
        publish()
      }
    })
    const unsub = subscribeDoc(doc.path, () => {
      useEditorState.getState().setDirty(panelId, isDirty(doc))
      const cur = useActiveEditor.getState().info
      if (cur?.panelId === panelId) useActiveEditor.getState().patch(panelId, { encoding: doc.encoding, eol: doc.eol })
    })
    useEditorState.getState().setDirty(panelId, isDirty(doc))
    return () => {
      disposed = true
      unsub()
      subs.forEach((s) => s.dispose())
      ref.current?.dispose()
      ref.current = null
      if (useActiveEditor.getState().info?.panelId === panelId) useActiveEditor.getState().set(null)
    }
  }, [doc, panelId, readOnly])

  useEffect(() => {
    void loadMonaco().then((m) => m.editor.setTheme(monacoThemeName(themeId)))
  }, [themeId])

  // смена стиля меняет и моноширинный шрифт по умолчанию
  useEffect(() => {
    const ed = ref.current
    if (!ed) return
    const opts = editorOptions(settings)
    ed.updateOptions(opts)
    void loadMonaco().then((m) => ensureEditorFont(m, opts.fontFamily))
  }, [settings, themeId])

  return <div ref={host} className="code-view" />
}

import { useEffect, useRef, useState } from 'react'
import type { editor } from 'monaco-editor/editor'
import { t } from '@efpat/shared/i18n'
import { invoke, onEvent } from '../../ipc'
import { joinPath } from '../../files/paths'
import { editorFontFamily, ensureEditorFont, loadMonaco, monacoThemeName } from '../../monaco/loader'
import { useApp } from '../../state/app'
import { acquireDoc, getDoc, isDirty, releaseDoc } from '../../files/documents'
import { languageOf } from '../../files/fileKinds'
import type { EditorProps } from '../registry'
import { attachSelection, explainDiff, useExplainDiff, type MonacoSelectionSource as AskSource } from '../selectionPort'

/** Что сравнивать. disk — версия на диске против правок в редакторе; text — два готовых текста. */
export type DiffParams =
  | { kind: 'disk'; path: string }
  | { kind: 'text'; key: string; title: string; path: string; left: string; right: string; leftLabel: string; rightLabel: string }
  /** версии из git: left/right — 'INDEX', 'HEAD', хеш (`abc^` — родитель) или 'WORKTREE' (файл на диске, правится) */
  | { kind: 'git'; root: string; path: string; origPath?: string; left: string; right: string; title: string }
  /** файл запроса на слияние с сервера: base — база сравнения (merge base), head — вершина ветки; тексты грузятся при открытии */
  | { kind: 'forge'; conn: string; project: string; path: string; oldPath?: string; base: string; head: string; title: string }

export function diffTitle(p: DiffParams): string {
  const name = p.path.split(/[\\/]/).pop() ?? p.path
  return p.kind === 'disk' ? t('{name} (диск ↔ редактор)', { name }) : p.title
}

export function diffKey(p: DiffParams): string {
  if (p.kind === 'disk') return `disk:${p.path.toLowerCase()}`
  if (p.kind === 'git') return `git:${p.root.toLowerCase()}|${p.left}|${p.right}|${p.path.toLowerCase()}`
  if (p.kind === 'forge') return `forge:${p.conn}|${p.project}|${p.base}|${p.head}|${p.path}`
  return p.key
}

const REF_LABEL = (ref: string): string =>
  ref === 'WORKTREE'
    ? t('Рабочая копия')
    : ref === 'INDEX'
      ? t('Индекс')
      : ref === 'HEAD'
        ? 'HEAD'
        : ref.endsWith('^')
          ? t('{ref}^ (родитель)', { ref: ref.slice(0, 8) })
          : ref.slice(0, 8)

/** Правая сторона диффа для «Спросить ИИ о выделенном»: живой файл правится, версия из git или с сервера — нет. */
function askSourceOf(p: DiffParams): AskSource {
  const live = (path: string): AskSource => ({ path, kind: 'diff', dirty: () => !!getDoc(path) && isDirty(getDoc(path)!) })
  if (p.kind === 'disk') return live(p.path)
  if (p.kind === 'git') return p.right === 'WORKTREE' ? live(joinPath(p.root, p.path)) : { path: joinPath(p.root, p.path), kind: 'diff', dirty: () => false, version: REF_LABEL(p.right) }
  if (p.kind === 'forge') return { path: p.path, kind: 'diff', dirty: () => false, version: t('ветка {sha}', { sha: p.head.slice(0, 8) }) }
  return { path: p.path, kind: 'diff', dirty: () => false, readOnly: true }
}

export function DiffEditor({ params, panelId }: EditorProps<DiffParams>) {
  const host = useRef<HTMLDivElement>(null)
  const themeId = useApp((s) => s.themeId)
  const fontSize = useApp((s) => s.settings?.editor.fontSize)
  const fontSetting = useApp((s) => s.settings?.editor.fontFamily)
  const [error, setError] = useState<string | null>(null)
  const ref = useRef<editor.IStandaloneDiffEditor | null>(null)

  useEffect(() => {
    let disposed = false
    const cleanup: (() => void)[] = []
    void (async () => {
      try {
        const monaco = await loadMonaco()
        const lang = languageOf(params.path)
        let original: editor.ITextModel
        let modified: editor.ITextModel
        if (params.kind === 'disk') {
          const doc = await acquireDoc(params.path)
          cleanup.push(() => releaseDoc(params.path))
          const disk = await invoke('fs.readText', { path: params.path, encoding: doc.encoding })
          original = monaco.editor.createModel(disk.text, lang)
          modified = doc.model
        } else if (params.kind === 'git') {
          const leftPath = params.origPath ?? params.path
          const l = await invoke('git.show', { root: params.root, ref: params.left, path: leftPath })
          original = monaco.editor.createModel(l.binary ? t('(двоичный файл)') : l.text, lang)
          if (params.right === 'WORKTREE') {
            // справа — живой документ: правки в диффе сохраняются как в обычном редакторе
            const abs = joinPath(params.root, params.path)
            try {
              const doc = await acquireDoc(abs)
              cleanup.push(() => releaseDoc(abs))
              modified = doc.model
            } catch {
              const empty = monaco.editor.createModel('', lang)
              cleanup.push(() => empty.dispose())
              modified = empty
            }
          } else {
            const r = await invoke('git.show', { root: params.root, ref: params.right, path: params.path })
            const m = monaco.editor.createModel(r.binary ? t('(двоичный файл)') : r.text, lang)
            cleanup.push(() => m.dispose())
            modified = m
          }
          // индекс меняется (проиндексировали ещё кусок) — левая сторона перечитывается
          if (params.left === 'INDEX') {
            const orig = original
            cleanup.push(
              onEvent('git.changed', ({ roots }) => {
                if (!roots.some((r) => r.toLowerCase() === params.root.toLowerCase())) return
                void invoke('git.show', { root: params.root, ref: 'INDEX', path: leftPath }).then((x) => {
                  if (!orig.isDisposed() && !x.binary && x.text !== orig.getValue()) orig.setValue(x.text)
                })
              }),
            )
          }
        } else if (params.kind === 'forge') {
          // с сервера по коммитам: добавленный файл — пусто слева, удалённый — пусто справа
          const [l, r] = await Promise.all([
            invoke('forge.file', { conn: params.conn, project: params.project, ref: params.base, path: params.oldPath ?? params.path }),
            invoke('forge.file', { conn: params.conn, project: params.project, ref: params.head, path: params.path }),
          ])
          original = monaco.editor.createModel(l.binary ? t('(двоичный файл)') : l.text, lang)
          const m = monaco.editor.createModel(r.binary ? t('(двоичный файл)') : r.text, lang)
          cleanup.push(() => m.dispose())
          modified = m
        } else {
          original = monaco.editor.createModel(params.left, lang)
          modified = monaco.editor.createModel(params.right, lang)
          cleanup.push(() => modified.dispose())
        }
        cleanup.push(() => original.dispose())
        if (disposed || !host.current) return cleanup.forEach((c) => c())
        const ed = monaco.editor.createDiffEditor(host.current, {
          automaticLayout: true,
          theme: monacoThemeName(useApp.getState().themeId),
          originalEditable: false,
          readOnly: params.kind === 'text' || params.kind === 'forge' || (params.kind === 'git' && params.right !== 'WORKTREE'),
          renderSideBySide: true,
          fontSize: useApp.getState().settings?.editor.fontSize,
          fontFamily: editorFontFamily(useApp.getState().settings?.editor.fontFamily),
          ignoreTrimWhitespace: false,
        })
        ensureEditorFont(monaco, editorFontFamily(useApp.getState().settings?.editor.fontFamily))
        ed.setModel({ original, modified })
        ref.current = ed
        cleanup.unshift(() => ed.dispose())
        // выделение справа — «Спросить ИИ о выделенном» (Ctrl+I, меню, кнопка)
        const ask = attachSelection(monaco, ed.getModifiedEditor(), panelId, askSourceOf(params))
        cleanup.unshift(() => ask.dispose())
      } catch (e) {
        setError((e as Error).message)
      }
    })()
    return () => {
      disposed = true
      ref.current = null
      cleanup.forEach((c) => c())
    }
  }, [params, panelId])

  useEffect(() => {
    void loadMonaco().then((m) => m.editor.setTheme(monacoThemeName(themeId)))
  }, [themeId])

  // шрифт — как у CodeView: по умолчанию моноширинный шрифт стиля, он меняется вместе со стилем
  useEffect(() => {
    const fontFamily = editorFontFamily(fontSetting)
    ref.current?.updateOptions({ fontSize, fontFamily })
    if (ref.current) void loadMonaco().then((m) => ensureEditorFont(m, fontFamily))
  }, [fontSize, fontSetting, themeId])

  // «Объяснить изменения» — модуль «Спросить ИИ о выделенном»
  const explainOn = useExplainDiff()
  if (error) return <div className="editor-message">{error}</div>
  const leftLabel = params.kind === 'disk' ? t('На диске') : params.kind === 'git' ? REF_LABEL(params.left) : params.kind === 'forge' ? t('База {sha}', { sha: params.base.slice(0, 8) }) : params.leftLabel
  const rightLabel =
    params.kind === 'disk' ? t('В редакторе (несохранённое)') : params.kind === 'git' ? REF_LABEL(params.right) : params.kind === 'forge' ? t('Ветка {sha}', { sha: params.head.slice(0, 8) }) : params.rightLabel
  // «Объяснить изменения»: куски диффа на момент нажатия (getLineChanges — null, пока дифф считается)
  const explain = () => {
    const ed = ref.current
    const model = ed?.getModel()
    const changes = ed?.getLineChanges()
    const path = params.kind === 'git' ? joinPath(params.root, params.path) : params.path
    explainDiff(
      model && changes
        ? {
            path,
            leftLabel,
            rightLabel,
            original: model.original.getValue(),
            modified: model.modified.getValue(),
            changes,
            ...(params.kind === 'git' ? { git: { root: params.root, left: params.left, right: params.right } } : {}),
            server: params.kind === 'forge',
          }
        : null,
    )
  }
  return (
    <div className="file-editor">
      <div className="diff-labels">
        <span>{leftLabel}</span>
        <span>{rightLabel}</span>
        {explainOn && (
          <button className="btn small diff-explain" title={t('Что изменилось — спросить ИИ: сводка, для заказчика, проверка')} onClick={explain}>
            <i className="codicon codicon-sparkle" /> {t('Объяснить изменения')}
          </button>
        )}
      </div>
      <div ref={host} className="code-view" />
    </div>
  )
}

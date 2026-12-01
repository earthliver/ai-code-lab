import { useEffect, useState, useSyncExternalStore } from 'react'
import { t } from '@efpat/shared/i18n'
import { invoke } from '../../ipc'
import { acquireDoc, isDirty, releaseDoc, reloadDoc, saveDoc, subscribeDoc, type Doc } from '../../files/documents'
import { viewKindOf } from '../../files/fileKinds'
import { basename, dirname } from '../../files/paths'
import { openEditor, useEditorState, type EditorProps } from '../registry'
import { CodeView } from './CodeView'
import { MarkdownView } from './MarkdownView'
import { HtmlPreview, ImageView, PdfView, PickButton } from './Previews'
import { formatKey } from '../../commands/keybindings'

export interface FileParams {
  path: string
  mode?: 'source' | 'preview'
  allowExternal?: boolean
}

/** Корень для протокола превью: папка рабочей области, в которой лежит файл, иначе папка файла. */
// Корень превью — папка самого файла, а не вся рабочая область: скрипты и ссылки HTML-страницы
// не должны дотягиваться до остального профиля (F4). Отчёты «в нашем стиле» самодостаточны.
export function previewRootFor(path: string): string {
  return dirname(path)
}

/** Документ на время жизни вкладки. */
function useDoc(path: string, enabled: boolean): { doc: Doc | null; error: string | null } {
  const [doc, setDoc] = useState<Doc | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    if (!enabled) return
    let alive = true
    let acquired = false
    acquireDoc(path)
      .then((d) => {
        acquired = true
        if (alive) setDoc(d)
        else releaseDoc(path)
      })
      .catch((e: Error) => alive && setError(e.message))
    return () => {
      alive = false
      if (acquired) releaseDoc(path)
      setDoc(null)
    }
  }, [path, enabled])
  return { doc, error }
}

function useDocVersion(doc: Doc | null): number {
  return useSyncExternalStore(
    (cb) => (doc ? subscribeDoc(doc.path, cb) : () => undefined),
    () => (doc ? doc.model.getAlternativeVersionId() * 4 + (doc.conflict ? 1 : 0) + (doc.deleted ? 2 : 0) : 0),
  )
}

function Banner({ doc }: { doc: Doc }) {
  useDocVersion(doc)
  if (doc.deleted)
    return (
      <div className="editor-banner warning">
        <i className="codicon codicon-warning" /> {t('Файл удалён на диске. Сохраните, чтобы восстановить его.')}
      </div>
    )
  if (doc.conflict)
    return (
      <div className="editor-banner warning">
        <i className="codicon codicon-warning" />
        <span>{t('Файл изменён на диске, а у вас есть несохранённые правки.')}</span>
        <button className="btn small" onClick={() => openEditor('diff', { kind: 'disk', path: doc.path })}>
          {t('Сравнить')}
        </button>
        <button className="btn small" onClick={() => void reloadDoc(doc, doc.encoding)}>
          {t('Загрузить с диска')}
        </button>
        <button className="btn small primary" onClick={() => void saveDoc(doc, { force: true })}>
          {t('Оставить мою версию')}
        </button>
      </div>
    )
  if (doc.truncated)
    return (
      <div className="editor-banner info">
        <i className="codicon codicon-info" /> {t('Файл больше 50 МБ — показаны первые 5 МБ, только для чтения.')}
        <button className="btn small" onClick={() => void invoke('fs.openExternal', { path: doc.path })}>
          {t('Открыть во внешней программе')}
        </button>
      </div>
    )
  if (doc.readOnly)
    return (
      <div className="editor-banner info">
        <i className="codicon codicon-lock" /> {t('Большой файл (больше 20 МБ) открыт только для чтения.')}
      </div>
    )
  return null
}

export function FileEditor({ params, panelId, api }: EditorProps<FileParams>) {
  const kind = viewKindOf(params.path)
  const previewable = kind === 'markdown' || kind === 'html'
  const mode = params.mode ?? (previewable ? 'preview' : 'source')
  const needsDoc = kind === 'code' || kind === 'markdown' || (kind === 'html' && mode === 'source')
  const { doc, error } = useDoc(params.path, needsDoc)
  const root = previewRootFor(params.path)
  // превью HTML: режим «Выбрать элемент» (щелчок по элементу страницы — в поле ввода чата)
  const [pick, setPick] = useState(false)

  useEffect(() => {
    if (!doc) return
    const st = useEditorState.getState()
    st.setSaver(panelId, () => saveDoc(doc))
    st.setDirty(panelId, isDirty(doc))
    const unsub = subscribeDoc(doc.path, () => useEditorState.getState().setDirty(panelId, isDirty(doc)))
    return () => {
      unsub()
      useEditorState.getState().setSaver(panelId, null)
    }
  }, [doc, panelId])

  const setParams = (p: Partial<FileParams>) => api.updateParameters({ ...params, ...p })

  if (kind === 'image') return <ImageView path={params.path} root={root} />
  if (kind === 'pdf') return <PdfView path={params.path} root={root} />
  if (error)
    return (
      <div className="editor-message">
        <i className="codicon codicon-error" />
        <div>{t('Не удалось открыть «{name}»', { name: basename(params.path) })}</div>
        <div className="muted small">{error}</div>
      </div>
    )

  const toolbar = previewable && (
    <div className="editor-toolbar">
      <button className={`btn small${mode === 'preview' ? ' primary' : ''}`} onClick={() => setParams({ mode: 'preview' })}>
        <i className="codicon codicon-open-preview" /> {t('Просмотр')}
      </button>
      <button className={`btn small${mode === 'source' ? ' primary' : ''}`} onClick={() => setParams({ mode: 'source' })}>
        <i className="codicon codicon-code" /> {t('Исходник')}
      </button>
      {kind === 'markdown' && (
        <button className="icon-btn" title={t('Просмотр сбоку ({key})', { key: formatKey('mod+k v') })} onClick={() => openEditor('md-preview', { path: params.path }, { side: true })}>
          <i className="codicon codicon-split-horizontal" />
        </button>
      )}
      {kind === 'html' && mode === 'preview' && <PickButton pick={pick} onToggle={() => setPick((p) => !p)} />}
      {kind === 'html' && mode === 'preview' && (
        <label className="toolbar-check" title={t('Загружать шрифты, картинки и скрипты из интернета')}>
          <input type="checkbox" checked={!!params.allowExternal} onChange={(e) => setParams({ allowExternal: e.target.checked })} />
          {t('Внешние ресурсы')}
        </label>
      )}
    </div>
  )

  if (kind === 'html' && mode === 'preview')
    return (
      <div className="file-editor">
        {toolbar}
        <HtmlPreview path={params.path} root={root} allowExternal={!!params.allowExternal} pick={pick} />
      </div>
    )

  if (!doc) return <div className="editor-message muted">{t('Загрузка…')}</div>
  if (doc.binary)
    return (
      <div className="editor-message">
        <i className="codicon codicon-file-binary" />
        <div>{t('«{name}» — двоичный файл', { name: basename(doc.path) })}</div>
        {/* без `trusted`: вкладку мог открыть щелчок по ссылке из ответа модели, поэтому проверка та же, что у ссылки */}
        <button className="btn" onClick={() => void invoke('fs.openExternal', { path: doc.path })}>
          {t('Открыть во внешней программе')}
        </button>
      </div>
    )

  return (
    <div className="file-editor">
      {toolbar}
      <Banner doc={doc} />
      {kind === 'markdown' && mode === 'preview' ? <MarkdownView doc={doc} root={root} panelId={panelId} /> : <CodeView doc={doc} panelId={panelId} />}
    </div>
  )
}

/** Отдельная вкладка «Просмотр» для markdown рядом с исходником (Ctrl+K V). */
export function MarkdownPreviewEditor({ params, panelId }: EditorProps<{ path: string }>) {
  const { doc, error } = useDoc(params.path, true)
  if (error) return <div className="editor-message">{error}</div>
  if (!doc) return <div className="editor-message muted">{t('Загрузка…')}</div>
  return <MarkdownView doc={doc} root={previewRootFor(params.path)} panelId={panelId} />
}

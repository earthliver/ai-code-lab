import { useCallback, useEffect, useRef, useState } from 'react'
import type { editor } from 'monaco-editor/editor'
import type { ForgeBranch, ForgeKind, ForgeProject, ForgeTreeEntry } from '@efpat/shared/forge'
import type { GitShowResult } from '@efpat/shared/git'
import { t } from '@efpat/shared/i18n'
import type { EditorProps } from '../editors/registry'
import { editorOptions } from '../editors/file/CodeView'
import { fileIcon, languageOf, viewKindOf } from '../files/fileKinds'
import { invoke } from '../ipc'
import { editorFontFamily, ensureEditorFont, loadMonaco, monacoThemeName } from '../monaco/loader'
import { useApp } from '../state/app'
import { notify } from '../state/notify'
import { openForgeFile, type ForgeFileParams } from './actions'
import { SafeMarkdown } from './SafeMarkdown'
import { connectionOf, useForge } from './store'
import { attachSelection, useSelectionOverlay } from '../editors/selectionPort'

/**
 * Файлы репозитория на сервере без клонирования: папки выбранной ветки, README папки, файл — во вкладке только для
 * чтения. Дерево и файлы берутся по SHA ветки (ветку могут обновить, пока вы смотрите, — версия не смешается).
 */

/** Где в «Файлах» сейчас пользователь: ветка и папка ('' — корень). Живёт во вкладке проекта, а не во «Файлах». */
export interface FilesAt {
  branch?: string
  dir: string
}

const open = (url: string) => void invoke('shell.openExternal', { url }).catch((e: Error) => notify('error', e.message))

/** Адрес файла или папки в браузере: GitLab — `/-/blob|tree/`, GitHub — `/blob|tree/`. */
export function webPathUrl(kind: ForgeKind | undefined, webUrl: string, ref: string, path: string, dir: boolean): string {
  const p = path ? `/${path.split('/').map(encodeURIComponent).join('/')}` : ''
  return `${webUrl}${kind === 'github' ? '' : '/-'}/${dir ? 'tree' : 'blob'}/${ref.split('/').map(encodeURIComponent).join('/')}${p}`
}

const README_RE = /^readme(\.(md|markdown|txt|rst))?$/i

function entryIcon(e: ForgeTreeEntry): { icon: string; color?: string } {
  if (e.type === 'dir') return { icon: 'folder' }
  if (e.type === 'submodule') return { icon: 'file-submodule' }
  if (e.type === 'symlink') return { icon: 'file-symlink-file' }
  return fileIcon(e.path)
}

function sizeText(n: number | undefined): string {
  if (n === undefined) return ''
  if (n < 1024) return t('{n} Б', { n })
  if (n < 1024 * 1024) return t('{n} КБ', { n: (n / 1024).toFixed(n < 10 * 1024 ? 1 : 0) })
  return t('{n} МБ', { n: (n / 1024 / 1024).toFixed(1) })
}

/** Вкладка «Файлы» проекта: ветка, путь, список папки, README. */
export function FilesTab({ conn, project, info, at, setAt }: { conn: string; project: string; info: ForgeProject | null; at: FilesAt; setAt: (a: FilesAt) => void }) {
  const kind = connectionOf(conn)?.kind
  const [branches, setBranches] = useState<ForgeBranch[] | null>(null)
  const [tree, setTree] = useState<{ entries: ForgeTreeEntry[]; truncated: boolean } | null>(null)
  const [readme, setReadme] = useState<{ path: string; text: string } | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [missing, setMissing] = useState(false)

  const loadBranches = useCallback(
    (refresh = false) =>
      invoke('forge.branches', { conn, project, refresh })
        .then((r) => setBranches(r.items))
        .catch((e: Error) => setError(e.message)),
    [conn, project],
  )
  useEffect(() => {
    setBranches(null)
    void loadBranches()
  }, [loadBranches])

  const branch = at.branch ?? info?.defaultBranch ?? branches?.find((b) => b.isDefault)?.name
  const sha = branches?.find((b) => b.name === branch)?.sha

  const loadTree = useCallback(
    async (refresh = false) => {
      if (!sha) return
      setLoading(true)
      setError(null)
      setMissing(false)
      setReadme(null)
      try {
        const r = await invoke('forge.tree', { conn, project, ref: sha, path: at.dir, refresh })
        setTree(r)
        if (!r) return setMissing(true)
        const files = r.entries.filter((e) => e.type === 'file' && README_RE.test(e.name))
        const rm = files.find((e) => /\.(md|markdown)$/i.test(e.name)) ?? files[0]
        if (rm) {
          const f = await invoke('forge.file', { conn, project, ref: sha, path: rm.path })
          if (!f.missing && !f.binary) setReadme({ path: rm.path, text: f.text })
        }
      } catch (e) {
        setError((e as Error).message)
      } finally {
        setLoading(false)
      }
    },
    [conn, project, sha, at.dir],
  )
  useEffect(() => {
    void loadTree()
  }, [loadTree])

  const go = (dir: string) => setAt({ ...at, dir })
  const segs = at.dir ? at.dir.split('/') : []

  if (branches && branches.length === 0) return <div className="muted pad">{t('Репозиторий пуст: на сервере ещё нет ни одной ветки')}</div>

  return (
    <>
      <div className="forge-filters">
        <select className="input" value={branch ?? ''} onChange={(e) => setAt({ branch: e.target.value, dir: at.dir })} title={t('Ветка')}>
          {!branches && branch && <option value={branch}>{branch}</option>}
          {branches?.map((b) => (
            <option key={b.name} value={b.name}>
              {b.name}
              {b.isDefault ? ` ${t('(по умолчанию)')}` : ''}
            </option>
          ))}
        </select>
        <div className="forge-crumbs ellipsis">
          <button className="link-btn" onClick={() => go('')} title={t('Корень репозитория')}>
            {project.split('/').pop()}
          </button>
          {segs.map((s, i) => (
            <span key={i}>
              {' / '}
              {i === segs.length - 1 ? <span>{s}</span> : <button className="link-btn" onClick={() => go(segs.slice(0, i + 1).join('/'))}>{s}</button>}
            </span>
          ))}
        </div>
        <span className="spacer" />
        {info && branch && (
          <button className="icon-btn" title={t('Открыть папку в браузере')} onClick={() => open(webPathUrl(kind, info.webUrl, branch, at.dir, true))}>
            <i className="codicon codicon-link-external" />
          </button>
        )}
        <button
          className="icon-btn"
          title={t('Обновить')}
          onClick={() => {
            // ветку могли обновить — сначала свежий SHA, потом папка
            void loadBranches(true).then(() => loadTree(true))
          }}
        >
          <i className={`codicon codicon-${loading ? 'loading codicon-modifier-spin' : 'refresh'}`} />
        </button>
      </div>
      {error && <div className="chat-notice error">{error}</div>}
      {missing && (
        <div className="chat-notice">
          {t('Папки «{dir}» нет в ветке {branch}', { dir: at.dir, branch: branch ?? '' })}{' '}
          <button className="btn small" onClick={() => go('')}>
            {t('В корень')}
          </button>
        </div>
      )}
      {branches && !sha && (
        <div className="chat-notice">
          {t('Ветки {branch} на сервере нет', { branch: branch ?? '' })}{' '}
          <button className="btn small" onClick={() => setAt({ dir: '' })}>
            {t('К ветке по умолчанию')}
          </button>
        </div>
      )}
      {!tree && !error && !missing && !(branches && !sha) && <div className="muted pad">{t('Загрузка…')}</div>}
      {tree && (
        <ul className="forge-list forge-tree">
          {at.dir && (
            <li className="list-row forge-row" onClick={() => go(segs.slice(0, -1).join('/'))} title={t('Наверх')}>
              <i className="codicon codicon-arrow-up" />
              <span>..</span>
            </li>
          )}
          {tree.entries.map((e) => {
            const ic = entryIcon(e)
            const sub = e.type === 'submodule'
            return (
              <li
                key={e.path}
                className={`list-row forge-row${sub ? ' disabled' : ''}`}
                title={sub ? t('Подмодуль — отдельный репозиторий, его файлы здесь не показываются') : e.path}
                onClick={() => {
                  if (e.type === 'dir') go(e.path)
                  else if (!sub && sha) openForgeFile({ conn, project, ref: sha, path: e.path, ...(branch ? { branch } : {}) })
                }}
              >
                <i className={`codicon codicon-${ic.icon}`} style={ic.color ? { color: ic.color } : undefined} />
                <span className="ellipsis forge-row-main">{e.name}</span>
                {sub && <span className="muted small">{t('подмодуль')}</span>}
                {e.size !== undefined && <span className="muted small">{sizeText(e.size)}</span>}
              </li>
            )
          })}
          {tree.entries.length === 0 && <li className="muted pad">{t('Папка пуста')}</li>}
        </ul>
      )}
      {tree?.truncated && <div className="muted small pad">{t('Показаны первые 1000 записей — остальное откройте в браузере')}</div>}
      {readme && info && sha && (
        <div className="forge-readme">
          <div className="forge-readme-head">
            <i className="codicon codicon-book" /> {readme.path.split('/').pop()}
          </div>
          {/\.(md|markdown)$/i.test(readme.path) ? (
            // относительные ссылки README — от его папки на сервере
            <SafeMarkdown text={readme.text} base={webPathUrl(kind, info.webUrl, sha, at.dir, true)} />
          ) : (
            <pre className="forge-readme-text">{readme.text}</pre>
          )}
        </div>
      )}
    </>
  )
}

/** «Спросить ИИ о выделенном» во вкладке файла с сервера: вкладка, подпись файла для модели и версия. */
interface AskAt {
  panelId: string
  path: string
  version: string
}

/** Monaco только для чтения над текстом (модель живёт, пока живёт вкладка). */
function ReadOnlyCode({ text, path, ask }: { text: string; path: string; ask?: AskAt }) {
  const host = useRef<HTMLDivElement>(null)
  const themeId = useApp((s) => s.themeId)
  const settings = useApp((s) => s.settings)
  const ref = useRef<editor.IStandaloneCodeEditor | null>(null)
  useEffect(() => {
    let disposed = false
    let model: editor.ITextModel | null = null
    let asking: { dispose(): void } | null = null
    void loadMonaco().then((monaco) => {
      if (disposed || !host.current) return
      model = monaco.editor.createModel(text, languageOf(path))
      ref.current = monaco.editor.create(host.current, {
        model,
        theme: monacoThemeName(useApp.getState().themeId),
        automaticLayout: true,
        readOnly: true,
        domReadOnly: true,
        ...editorOptions(useApp.getState().settings),
      })
      ensureEditorFont(monaco, editorFontFamily(useApp.getState().settings?.editor.fontFamily))
      // на диске файла нет: агенту — только фрагмент с пометкой версии, правки нет
      if (ask) asking = attachSelection(monaco, ref.current, ask.panelId, { path: ask.path, dirty: () => false, readOnly: true, version: ask.version, server: true })
    })
    return () => {
      disposed = true
      asking?.dispose()
      ref.current?.dispose()
      ref.current = null
      model?.dispose()
    }
  }, [text, path])
  useEffect(() => {
    void loadMonaco().then((m) => m.editor.setTheme(monacoThemeName(themeId)))
    ref.current?.updateOptions(editorOptions(settings))
  }, [themeId, settings])
  return <div ref={host} className="code-view" />
}

/** Вкладка файла с сервера: исходник только для чтения, markdown — ещё и просмотром. */
export function ForgeFileEditor({ params, api }: EditorProps<ForgeFileParams>) {
  const [file, setFile] = useState<GitShowResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [info, setInfo] = useState<ForgeProject | null>(null)
  const loaded = useForge((s) => s.loaded)
  const kind = connectionOf(params.conn)?.kind
  useEffect(() => {
    if (!loaded) void useForge.getState().load()
  }, [loaded])
  useEffect(() => {
    setFile(null)
    setError(null)
    invoke('forge.file', { conn: params.conn, project: params.project, ref: params.ref, path: params.path })
      .then(setFile)
      .catch((e: Error) => setError(e.message))
    invoke('forge.project', { conn: params.conn, project: params.project })
      .then(setInfo)
      .catch(() => undefined)
  }, [params.conn, params.project, params.ref, params.path])

  const isMd = viewKindOf(params.path) === 'markdown'
  const mode = params.mode ?? (isMd ? 'preview' : 'source')
  const webUrl = info ? webPathUrl(kind, info.webUrl, params.branch ?? params.ref, params.path, false) : null
  const toBrowser = webUrl && (
    <button className="btn small" onClick={() => open(webUrl)}>
      <i className="codicon codicon-link-external" /> {t('Открыть в браузере')}
    </button>
  )
  const dir = params.path.split('/').slice(0, -1).join('/')

  // «Спросить ИИ о выделенном»: файл с сервера только для чтения и на диске его нет — фрагмент уходит с версией
  const askAt: AskAt = { panelId: api.id, path: `${params.project}/${params.path}`, version: params.branch ?? params.ref.slice(0, 8) }
  const previewRef = useRef<HTMLDivElement>(null)
  const inPreview = !!file && !file.binary && !file.missing && isMd && mode === 'preview'
  const ask = useSelectionOverlay(
    previewRef,
    () => (previewRef.current && file ? { kind: 'text', el: previewRef.current, text: file.text, file: { path: askAt.path, version: askAt.version, server: true } } : null),
    inPreview ? api.id : undefined,
  )

  return (
    <div className="file-editor">
      <div className="editor-toolbar">
        <i className="codicon codicon-lock" title={t('Файл с сервера — только для чтения')} />
        <span className="muted small ellipsis" title={`${params.project}: ${params.path}`}>
          {params.project} · {params.path}
        </span>
        <span className="chip" title={params.ref}>
          {params.branch ?? params.ref.slice(0, 8)}
        </span>
        <span className="spacer" />
        {isMd && file && !file.binary && !file.missing && (
          <>
            <button className={`btn small${mode === 'preview' ? ' primary' : ''}`} onClick={() => api.updateParameters({ ...params, mode: 'preview' })}>
              <i className="codicon codicon-open-preview" /> {t('Просмотр')}
            </button>
            <button className={`btn small${mode === 'source' ? ' primary' : ''}`} onClick={() => api.updateParameters({ ...params, mode: 'source' })}>
              <i className="codicon codicon-code" /> {t('Исходник')}
            </button>
          </>
        )}
        {toBrowser}
      </div>
      {error ? (
        <div className="editor-message">
          <i className="codicon codicon-error" />
          <div>{t('Не удалось загрузить файл с сервера')}</div>
          <div className="muted small">{error}</div>
          {toBrowser}
        </div>
      ) : !file ? (
        <div className="editor-message muted">{t('Загрузка…')}</div>
      ) : file.missing ? (
        <div className="editor-message">{t('Файла нет в этой версии')}</div>
      ) : file.binary ? (
        <div className="editor-message">
          <i className="codicon codicon-file-binary" />
          <div>{t('«{name}» — двоичный файл', { name: params.path.split('/').pop() ?? params.path })}</div>
          {toBrowser}
        </div>
      ) : isMd && mode === 'preview' ? (
        <div ref={previewRef} className="forge-file-preview scroll-y" onMouseUp={ask.onMouseUp} onKeyUp={ask.onKeyUp} onContextMenu={ask.onContextMenu}>
          <SafeMarkdown text={file.text} base={info ? webPathUrl(kind, info.webUrl, params.ref, dir, true) : ''} lines />
          {ask.button}
        </div>
      ) : (
        <ReadOnlyCode text={file.text} path={params.path} ask={askAt} />
      )}
    </div>
  )
}

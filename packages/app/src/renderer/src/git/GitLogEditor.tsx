import { useEffect, useState } from 'react'
import type { GitCommit, GitFileChange, GraphRow } from '@efpat/shared/git'
import { locale, t } from '@efpat/shared/i18n'
import { invoke } from '../ipc'
import type { EditorProps } from '../editors/registry'
import { notify } from '../state/notify'
import { fileIcon } from '../files/fileKinds'
import { openCommitChange } from './actions'

export interface GitLogParams {
  root: string
  /** история одного файла (путь от корня репозитория) */
  path?: string
}

const ROW_H = 26
const LANE_W = 14
const PAGE = 300
/** Цвета линий графа — токены --c-graph-1…8 (workbench.css; стиль может перекрасить). */
const GRAPH_COLORS = 8
const color = (i: number) => `var(--c-graph-${(i % GRAPH_COLORS) + 1})`

/** Граф строки: линии сверху к точке, от точки вниз и сквозные. Цвета — через style: var() в атрибуты SVG не подставляется. */
function Graph({ row, width }: { row: GraphRow; width: number }) {
  const x = (lane: number) => 8 + lane * LANE_W
  const mid = ROW_H / 2
  return (
    <svg className="git-graph" width={8 + width * LANE_W} height={ROW_H}>
      {row.up.map((l, i) => (
        <path key={'u' + i} d={`M${x(l.from)} 0 C${x(l.from)} ${mid / 2} ${x(l.to)} ${mid / 2} ${x(l.to)} ${mid}`} style={{ stroke: color(l.to) }} fill="none" strokeWidth={2} />
      ))}
      {row.down.map((l, i) => (
        <path key={'d' + i} d={`M${x(l.from)} ${mid} C${x(l.from)} ${mid * 1.5} ${x(l.to)} ${mid * 1.5} ${x(l.to)} ${ROW_H}`} style={{ stroke: color(l.to) }} fill="none" strokeWidth={2} />
      ))}
      <circle cx={x(row.lane)} cy={mid} r={4} style={{ fill: color(row.lane), stroke: 'var(--c-bg)' }} strokeWidth={1.5} />
    </svg>
  )
}

function when(ms: number): string {
  return new Date(ms).toLocaleString(locale(), { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })
}

/** Вкладка «История Git»: коммиты с графом, файлы выбранного коммита, дифф по щелчку. */
export function GitLogEditor({ params }: EditorProps<GitLogParams>) {
  const [commits, setCommits] = useState<GitCommit[]>([])
  const [rows, setRows] = useState<GraphRow[]>([])
  const [more, setMore] = useState(true)
  const [loading, setLoading] = useState(false)
  const [sel, setSel] = useState<GitCommit | null>(null)
  const [files, setFiles] = useState<GitFileChange[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = async (skip: number) => {
    setLoading(true)
    try {
      // граф считается по всему загруженному списку: страницу догружаем и пересчитываем целиком
      const res = await invoke('git.log', { root: params.root, path: params.path, max: skip + PAGE, all: !params.path })
      setCommits(res.commits)
      setRows(res.rows)
      setMore(res.commits.length >= skip + PAGE)
      setError(null)
    } catch (e) {
      // вкладка из сохранённой раскладки могла пережить репозиторий — пишем в самой вкладке, без всплывающих ошибок
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    void load(0)
  }, [params.root, params.path])

  useEffect(() => {
    setFiles(null)
    if (!sel) return
    void invoke('git.commitFiles', { root: params.root, hash: sel.hash })
      .then(setFiles)
      .catch((e: Error) => notify('error', e.message))
  }, [sel, params.root])

  const width = Math.max(1, ...rows.map((r) => r.width))
  return (
    <div className="git-log">
      <div className="git-log-head">
        <i className="codicon codicon-history" />
        <span className="ellipsis">
          {params.path ? t('История файла {path}', { path: params.path }) : t('История коммитов')} <span className="muted">— {params.root}</span>
        </span>
        <span className="spacer" />
        <button className="icon-btn" title={t('Обновить')} onClick={() => void load(0)}>
          <i className={`codicon codicon-${loading ? 'loading codicon-modifier-spin' : 'refresh'}`} />
        </button>
      </div>
      <div className="git-log-list scroll-y">
        {error && <div className="chat-notice error">{error}</div>}
        {commits.length === 0 && !loading && !error && <div className="muted pad">{t('Коммитов нет')}</div>}
        {commits.map((c, i) => (
          <div key={c.hash} className={`git-log-row${sel?.hash === c.hash ? ' active' : ''}`} onClick={() => setSel(c)} title={`${c.hash}\n${c.author} <${c.email}>`}>
            {rows[i] && <Graph row={rows[i]!} width={width} />}
            <span className="git-log-subject ellipsis">
              {c.refs.map((r) => (
                <span key={r} className={`git-ref${r.startsWith('HEAD') ? ' head' : r.startsWith('tag:') ? ' tag' : r.includes('/') ? ' remote' : ''}`}>
                  {r.replace(/^tag: /, '🏷 ')}
                </span>
              ))}
              {c.subject}
            </span>
            <span className="muted small git-log-author ellipsis">{c.author}</span>
            <span className="muted small git-log-date">{when(c.date)}</span>
            <span className="muted small git-log-hash">{c.hash.slice(0, 7)}</span>
          </div>
        ))}
        {more && commits.length > 0 && (
          <button className="link-inline pad" disabled={loading} onClick={() => void load(commits.length)}>
            {t('Загрузить ещё')}
          </button>
        )}
      </div>
      {sel && (
        <div className="git-log-detail scroll-y">
          <div className="git-log-detail-head">
            <b>{sel.subject}</b>
            <div className="muted small">
              {sel.hash} · {sel.author} · {when(sel.date)}
              {sel.parents.length > 1 ? ` · ${t('слияние ({n} родителя), файлы — относительно первого', { n: sel.parents.length })}` : ''}
            </div>
          </div>
          {!files && <div className="muted small pad">{t('Загрузка…')}</div>}
          {files && files.length === 0 && <div className="muted small pad">{t('Файлы не менялись')}</div>}
          <ul className="list">
            {files?.map((f) => {
              const ic = fileIcon(f.path)
              const hit = params.path && (f.path === params.path || f.orig === params.path)
              return (
                <li key={f.path} className={`list-row git-row${hit ? ' active' : ''}`} onClick={() => openCommitChange(params.root, sel.hash, f)} title={f.orig ? `${f.orig} → ${f.path}` : f.path}>
                  <i className={`codicon codicon-${ic.icon}`} style={ic.color ? { color: ic.color } : undefined} />
                  <span className="ellipsis git-name">{f.path}</span>
                  {f.orig && <span className="muted small ellipsis">← {f.orig}</span>}
                  <span className={`git-letter ${f.kind === 'deleted' ? 'deleted' : f.kind === 'added' ? 'added' : f.kind === 'renamed' ? 'renamed' : 'modified'}`}>{f.letter}</span>
                </li>
              )
            })}
          </ul>
        </div>
      )}
    </div>
  )
}

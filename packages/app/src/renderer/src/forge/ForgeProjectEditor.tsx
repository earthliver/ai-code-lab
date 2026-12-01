import { useCallback, useEffect, useState } from 'react'
import type { ForgeMr, ForgeMrState, ForgeProject } from '@efpat/shared/forge'
import { t } from '@efpat/shared/i18n'
import type { EditorProps } from '../editors/registry'
import { invoke } from '../ipc'
import { whenText } from '../workbench/time'
import { notify } from '../state/notify'
import { openForgeMr, type ForgeProjectParams, type ForgeProjectTab } from './actions'
import { mrRef, mrStateLabel, pipelineLabel } from './labels'
import { connectionOf, useForge } from './store'
import { BranchesTab, CommitsTab } from './ForgeHistory'
import { PipelinesTab } from './ForgePipelines'
import { FilesTab, type FilesAt } from './ForgeFiles'

type MrState = ForgeMrState | 'all'
type MrScope = 'all' | 'mine' | 'assigned' | 'review'

/** Строка запроса на слияние: состояние, номер, заголовок; ниже — автор, ветки, когда, пайплайн, комментарии. */
function MrRow({ conn, project, m }: { conn: string; project: string; m: ForgeMr }) {
  const st = mrStateLabel(m.state)
  const pl = m.pipeline ? pipelineLabel(m.pipeline) : null
  return (
    <li className="list-row two-line forge-row" onClick={() => openForgeMr(conn, project, m.number, m.title)} title={m.webUrl}>
      <i className={`codicon codicon-${st.icon}`} style={{ color: st.color }} title={st.label} />
      <div className="forge-row-main">
        <div className="ellipsis">
          <span className="muted">{mrRef(conn, m.number)}</span> {m.title}
          {m.draft && <span className="chip forge-chip">{t('черновик')}</span>}
        </div>
        <div className="muted small ellipsis">
          {m.author.name}
          {m.source && (
            <>
              {' · '}
              <span className="forge-branch">{m.source}</span> → <span className="forge-branch">{m.target}</span>
            </>
          )}
          {' · '}
          {whenText(m.updatedAt)}
        </div>
      </div>
      {pl && <i className={`codicon codicon-${pl.icon}`} style={{ color: pl.color }} title={t('Пайплайн: {status}', { status: pl.label })} />}
      {!!m.comments && (
        <span className="muted small forge-count" title={t('Комментариев: {n}', { n: m.comments })}>
          <i className="codicon codicon-comment" /> {m.comments}
        </span>
      )}
    </li>
  )
}

function MrsTab({ conn, project }: { conn: string; project: string }) {
  const [state, setState] = useState<MrState>('opened')
  const [scope, setScope] = useState<MrScope>('all')
  const [search, setSearch] = useState('')
  const [items, setItems] = useState<ForgeMr[]>([])
  const [next, setNext] = useState<number | undefined>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(
    async (page = 1, refresh = false) => {
      setLoading(true)
      setError(null)
      try {
        const r = await invoke('forge.mrs', { conn, project, state, scope, ...(search.trim() ? { search: search.trim() } : {}), page, refresh })
        setItems((prev) => (page === 1 ? r.items : [...prev, ...r.items]))
        setNext(r.next)
      } catch (e) {
        setError((e as Error).message)
      } finally {
        setLoading(false)
      }
    },
    [conn, project, state, scope, search],
  )
  useEffect(() => {
    const id = setTimeout(() => void load(1), search ? 300 : 0)
    return () => clearTimeout(id)
  }, [load, search])
  return (
    <>
      <div className="forge-filters">
        <select className="input" value={state} onChange={(e) => setState(e.target.value as MrState)} title={t('Состояние')}>
          <option value="opened">{t('Открытые')}</option>
          <option value="merged">{t('Слитые')}</option>
          <option value="closed">{t('Закрытые')}</option>
          <option value="all">{t('Все')}</option>
        </select>
        <select className="input" value={scope} onChange={(e) => setScope(e.target.value as MrScope)} title={t('Чьи')}>
          <option value="all">{t('Все авторы')}</option>
          <option value="mine">{t('Мои')}</option>
          <option value="assigned">{t('Назначены мне')}</option>
          <option value="review">{t('Ждут моего ревью')}</option>
        </select>
        <input className="input" placeholder={t('Поиск по заголовку')} value={search} onChange={(e) => setSearch(e.target.value)} />
        <button className="icon-btn" title={t('Обновить')} onClick={() => void load(1, true)}>
          <i className={`codicon codicon-${loading ? 'loading codicon-modifier-spin' : 'refresh'}`} />
        </button>
      </div>
      {error && <div className="chat-notice error">{error}</div>}
      {!loading && !error && items.length === 0 && <div className="muted pad">{t('Запросов нет')}</div>}
      <ul className="forge-list">
        {items.map((m) => (
          <MrRow key={m.number} conn={conn} project={project} m={m} />
        ))}
      </ul>
      {next && (
        <button className="btn small" disabled={loading} onClick={() => void load(next)}>
          {t('Загрузить ещё')}
        </button>
      )}
    </>
  )
}

const TABS: [ForgeProjectTab, string][] = [
  ['files', t('Файлы')],
  ['mrs', t('Запросы на слияние')],
  ['branches', t('Ветки')],
  ['commits', t('Коммиты')],
  ['pipelines', t('Пайплайны')],
]

/** Вкладка проекта на сервере: файлы, запросы на слияние, ветки, коммиты, пайплайны. */
export function ForgeProjectEditor({ params }: EditorProps<ForgeProjectParams>) {
  const [tab, setTab] = useState<ForgeProjectTab>(params.tab ?? 'mrs')
  // ветка и папка «Файлов» переживают переход на другие внутренние вкладки
  const [filesAt, setFilesAt] = useState<FilesAt>({ dir: '' })
  const [project, setProject] = useState<ForgeProject | null>(null)
  const [error, setError] = useState<string | null>(null)
  const loaded = useForge((s) => s.loaded)
  const conn = connectionOf(params.conn)
  useEffect(() => {
    if (!loaded) void useForge.getState().load()
  }, [loaded])
  useEffect(() => {
    setTab(params.tab ?? 'mrs')
  }, [params.tab, params.tabAt])
  useEffect(() => {
    setError(null)
    invoke('forge.project', { conn: params.conn, project: params.project })
      .then(setProject)
      .catch((e: Error) => setError(e.message))
  }, [params.conn, params.project])
  if (loaded && !conn) return <div className="editor-message">{t('Подключение к серверу не найдено — подключите его в «Аккаунтах»')}</div>
  return (
    <div className="forge-editor">
      <div className="forge-head">
        <i className={`codicon codicon-${conn?.kind === 'github' ? 'github' : 'repo'}`} />
        <h2 className="ellipsis">{params.project}</h2>
        {conn && <span className="chip">{conn.webHost}</span>}
        <span className="spacer" />
        {project && (
          <button className="btn small" onClick={() => void invoke('shell.openExternal', { url: project.webUrl }).catch((e: Error) => notify('error', e.message))}>
            <i className="codicon codicon-link-external" /> {t('Открыть в браузере')}
          </button>
        )}
      </div>
      {error && <div className="chat-notice error">{error}</div>}
      {project && (
        <div className="ui-facts forge-facts">
          <span>{t('Ветка по умолчанию')}</span>
          <span className="forge-branch">{project.defaultBranch}</span>
          {project.description && (
            <>
              <span>{t('Описание')}</span>
              <span>{project.description}</span>
            </>
          )}
        </div>
      )}
      <div className="ui-tabs">
        {TABS.map(([id, label]) => (
          <button key={id} className={`ui-tab${tab === id ? ' active' : ''}`} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>
      <div className="ui-tab-body scroll-y">
        {tab === 'files' && <FilesTab conn={params.conn} project={params.project} info={project} at={filesAt} setAt={setFilesAt} />}
        {tab === 'mrs' && <MrsTab conn={params.conn} project={params.project} />}
        {tab === 'branches' && <BranchesTab conn={params.conn} project={params.project} defaultBranch={project?.defaultBranch ?? 'main'} />}
        {tab === 'commits' && <CommitsTab conn={params.conn} project={params.project} />}
        {tab === 'pipelines' && <PipelinesTab conn={params.conn} project={params.project} />}
      </div>
    </div>
  )
}

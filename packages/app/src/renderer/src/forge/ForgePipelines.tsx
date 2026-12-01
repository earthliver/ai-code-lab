import { useCallback, useEffect, useState } from 'react'
import type { ForgeJob, ForgePipeline } from '@efpat/shared/forge'
import { t } from '@efpat/shared/i18n'
import { invoke } from '../ipc'
import { whenText } from '../workbench/time'
import { notify } from '../state/notify'
import { durationText, pipelineLabel } from './labels'

const open = (url: string) => void invoke('shell.openExternal', { url }).catch((e: Error) => notify('error', e.message))

/** Джоб: статус, имя, этап, длительность; журнал — в приложении (GitLab) или в браузере (GitHub). */
function JobRow({ conn, project, j }: { conn: string; project: string; j: ForgeJob }) {
  const [log, setLog] = useState<{ text: string; truncated: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  const st = pipelineLabel(j.status)
  const showLog = async () => {
    if (log) return setLog(null)
    setBusy(true)
    try {
      const r = await invoke('forge.jobLog', { conn, project, jobId: j.id })
      if (r) setLog(r)
      else open(j.webUrl)
    } catch (e) {
      notify('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <li className="forge-job">
      <div className="list-row forge-row small">
        <i className={`codicon codicon-${st.icon}`} style={{ color: st.color }} title={st.label} />
        <span className="ellipsis">
          {j.stage && <span className="muted">{j.stage} · </span>}
          {j.name}
          {j.allowFailure && <span className="muted"> ({t('ошибка допустима')})</span>}
        </span>
        <span className="spacer" />
        <span className="muted">{durationText(j.durationSec)}</span>
        {j.hasLog ? (
          <button className="btn small" disabled={busy} onClick={() => void showLog()}>
            <i className={`codicon codicon-${busy ? 'loading codicon-modifier-spin' : 'output'}`} /> {log ? t('Скрыть журнал') : t('Журнал')}
          </button>
        ) : (
          <button className="icon-btn" title={t('Открыть в браузере')} onClick={() => open(j.webUrl)}>
            <i className="codicon codicon-link-external" />
          </button>
        )}
      </div>
      {log && (
        <>
          {log.truncated && <div className="muted small pad">{t('Показан конец журнала')}</div>}
          <pre className="forge-log">{log.text}</pre>
        </>
      )}
    </li>
  )
}

/** Пайплайн: статус, номер, ветка, событие, когда, длительность; раскрыть — джобы. */
function PipelineRow({ conn, project, p }: { conn: string; project: string; p: ForgePipeline }) {
  const [jobs, setJobs] = useState<ForgeJob[] | null>(null)
  const [openRow, setOpen] = useState(false)
  const st = pipelineLabel(p.status)
  const toggle = () => {
    setOpen((o) => !o)
    if (jobs) return
    invoke('forge.jobs', { conn, project, pipelineId: p.id })
      .then(setJobs)
      .catch((e: Error) => notify('error', e.message))
  }
  return (
    <li>
      <div className="list-row two-line forge-row" onClick={toggle}>
        <i className={`codicon codicon-${st.icon}`} style={{ color: st.color }} title={st.label} />
        <div className="forge-row-main">
          <div className="ellipsis">
            {p.name ? `${p.name} ` : ''}#{p.id} · <span className="forge-branch">{p.ref}</span>
            <span className="muted"> · {st.label}</span>
          </div>
          <div className="muted small ellipsis">
            {[p.event, whenText(p.createdAt), durationText(p.durationSec), p.sha.slice(0, 8)].filter(Boolean).join(' · ')}
          </div>
        </div>
        <button
          className="icon-btn"
          title={t('Открыть в браузере')}
          onClick={(e) => {
            e.stopPropagation()
            open(p.webUrl)
          }}
        >
          <i className="codicon codicon-link-external" />
        </button>
      </div>
      {openRow && (
        <ul className="forge-list forge-jobs">
          {jobs === null ? <li className="muted pad">{t('Загрузка…')}</li> : jobs.length === 0 ? <li className="muted pad">{t('Джобов нет')}</li> : jobs.map((j) => <JobRow key={j.id} conn={conn} project={project} j={j} />)}
        </ul>
      )}
    </li>
  )
}

/** Пайплайны проекта (фильтр по ветке) или одного запроса на слияние. */
export function PipelinesTab({ conn, project, mr }: { conn: string; project: string; mr?: number }) {
  const [ref, setRef] = useState('')
  const [items, setItems] = useState<ForgePipeline[]>([])
  const [next, setNext] = useState<number | undefined>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(
    async (page = 1, refresh = false) => {
      setLoading(true)
      setError(null)
      try {
        const r = await invoke('forge.pipelines', { conn, project, ...(mr ? { mr } : ref.trim() ? { ref: ref.trim() } : {}), page, refresh })
        setItems((prev) => (page === 1 ? r.items : [...prev, ...r.items]))
        setNext(r.next)
      } catch (e) {
        setError((e as Error).message)
      } finally {
        setLoading(false)
      }
    },
    [conn, project, mr, ref],
  )
  useEffect(() => {
    const id = setTimeout(() => void load(1), ref ? 400 : 0)
    return () => clearTimeout(id)
  }, [load, ref])
  return (
    <>
      <div className="forge-filters">
        {!mr && <input className="input" placeholder={t('Ветка (пусто — все)')} value={ref} onChange={(e) => setRef(e.target.value)} />}
        <button className="icon-btn" title={t('Обновить')} onClick={() => void load(1, true)}>
          <i className={`codicon codicon-${loading ? 'loading codicon-modifier-spin' : 'refresh'}`} />
        </button>
      </div>
      {error && <div className="chat-notice error">{error}</div>}
      {!loading && !error && items.length === 0 && <div className="muted pad">{t('Пайплайнов нет')}</div>}
      <ul className="forge-list">
        {items.map((p) => (
          <PipelineRow key={p.id} conn={conn} project={project} p={p} />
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

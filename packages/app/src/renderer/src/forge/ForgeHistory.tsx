import { useCallback, useEffect, useState } from 'react'
import type { ForgeBranch, ForgeCommit, ForgeCompare, ForgeFileDiff, ForgePush } from '@efpat/shared/forge'
import { t } from '@efpat/shared/i18n'
import { invoke } from '../ipc'
import { whenText } from '../workbench/time'
import { notify } from '../state/notify'
import { openForgeMr } from './actions'
import { FileDiffs } from './FileDiffs'
import { mrRef } from './labels'

/** Коммит: заголовок, автор, когда, короткий хеш; по щелчку — файлы и патчи, «Сравнить рядом» против родителя. */
function CommitRow({ conn, project, c }: { conn: string; project: string; c: ForgeCommit }) {
  const [open, setOpen] = useState(false)
  const [detail, setDetail] = useState<{ files: ForgeFileDiff[]; truncated: boolean; parent?: string } | null>(null)
  const toggle = () => {
    setOpen((o) => !o)
    if (detail) return
    invoke('forge.commit', { conn, project, sha: c.sha })
      .then((r) => setDetail({ files: r.files, truncated: r.truncated, parent: r.commit.parents?.[0] }))
      .catch((e: Error) => notify('error', e.message))
  }
  return (
    <li className="forge-commit">
      <div className="list-row two-line forge-row" onClick={toggle} title={c.message ?? c.title}>
        <i className={`codicon codicon-chevron-${open ? 'down' : 'right'}`} />
        <div className="forge-row-main">
          <div className="ellipsis">{c.title}</div>
          <div className="muted small ellipsis">
            {c.author} · {whenText(c.date)} · <code>{c.sha.slice(0, 8)}</code>
          </div>
        </div>
      </div>
      {open && (detail ? <FileDiffs files={detail.files} truncated={detail.truncated} side={detail.parent ? { conn, project, base: detail.parent, head: c.sha, label: c.sha.slice(0, 8) } : undefined} /> : <div className="muted pad">{t('Загрузка…')}</div>)}
    </li>
  )
}

/** Ветки сервера: последний коммит, автор, дата, MR; выбрали — сравнение с веткой по умолчанию. */
export function BranchesTab({ conn, project, defaultBranch }: { conn: string; project: string; defaultBranch: string }) {
  const [search, setSearch] = useState('')
  const [items, setItems] = useState<ForgeBranch[]>([])
  const [truncated, setTruncated] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [picked, setPicked] = useState<string | null>(null)
  const [cmp, setCmp] = useState<ForgeCompare | null>(null)
  const load = useCallback(
    async (refresh = false) => {
      setLoading(true)
      setError(null)
      try {
        const r = await invoke('forge.branches', { conn, project, ...(search.trim() ? { search: search.trim() } : {}), refresh })
        setItems(r.items)
        setTruncated(!!r.truncated)
      } catch (e) {
        setError((e as Error).message)
      } finally {
        setLoading(false)
      }
    },
    [conn, project, search],
  )
  useEffect(() => {
    const id = setTimeout(() => void load(), search ? 300 : 0)
    return () => clearTimeout(id)
  }, [load, search])
  const pick = (b: ForgeBranch) => {
    if (picked === b.name) return setPicked(null)
    setPicked(b.name)
    setCmp(null)
    if (b.name === defaultBranch) return
    invoke('forge.compare', { conn, project, base: defaultBranch, head: b.name })
      .then(setCmp)
      .catch((e: Error) => notify('error', e.message))
  }
  return (
    <>
      <div className="forge-filters">
        <input className="input" placeholder={t('Поиск ветки')} value={search} onChange={(e) => setSearch(e.target.value)} />
        <button className="icon-btn" title={t('Обновить')} onClick={() => void load(true)}>
          <i className={`codicon codicon-${loading ? 'loading codicon-modifier-spin' : 'refresh'}`} />
        </button>
      </div>
      {error && <div className="chat-notice error">{error}</div>}
      <ul className="forge-list">
        {items.map((b) => (
          <li key={b.name}>
            <div className={`list-row two-line forge-row${picked === b.name ? ' selected' : ''}`} onClick={() => pick(b)}>
              <i className="codicon codicon-git-branch" />
              <div className="forge-row-main">
                <div className="ellipsis">
                  <span className="forge-branch">{b.name}</span>
                  {b.isDefault && <span className="chip forge-chip">{t('по умолчанию')}</span>}
                  {b.protected && <span className="chip forge-chip">{t('защищена')}</span>}
                  {b.merged && <span className="chip forge-chip">{t('слита')}</span>}
                </div>
                <div className="muted small ellipsis">
                  {[b.title, b.author, whenText(b.date)].filter(Boolean).join(' · ') || b.sha.slice(0, 8)}
                </div>
              </div>
              {b.mrNumber !== undefined && (
                <button
                  className="btn small"
                  title={t('Открыть запрос на слияние')}
                  onClick={(e) => {
                    e.stopPropagation()
                    openForgeMr(conn, project, b.mrNumber!)
                  }}
                >
                  <i className="codicon codicon-git-pull-request" /> {mrRef(conn, b.mrNumber)}
                </button>
              )}
            </div>
            {picked === b.name && b.name !== defaultBranch && (
              <div className="forge-compare">
                {!cmp ? (
                  <div className="muted pad">{t('Сравнение с {base}…', { base: defaultBranch })}</div>
                ) : (
                  <>
                    <div className="small">
                      {t('Относительно {base}: впереди на {ahead}, позади на {behind}', { base: defaultBranch, ahead: cmp.ahead, behind: cmp.behind })}
                    </div>
                    <ul className="forge-list">
                      {cmp.commits.map((c) => (
                        <CommitRow key={c.sha} conn={conn} project={project} c={c} />
                      ))}
                    </ul>
                    <FileDiffs files={cmp.files} truncated={cmp.truncated} />
                  </>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      {truncated && <div className="muted small pad">{t('Показаны не все ветки — уточните поиск')}</div>}
    </>
  )
}

const PUSH_KIND: Record<ForgePush['kind'], string> = { push: 'arrow-up', force_push: 'warning', create: 'add', delete: 'trash' }

/** Коммиты ветки и лента «кто что отправил» на сервер. */
export function CommitsTab({ conn, project }: { conn: string; project: string }) {
  const [ref, setRef] = useState('')
  const [items, setItems] = useState<ForgeCommit[]>([])
  const [next, setNext] = useState<number | undefined>()
  const [pushes, setPushes] = useState<ForgePush[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(
    async (page = 1) => {
      setLoading(true)
      setError(null)
      try {
        const r = await invoke('forge.commits', { conn, project, ...(ref.trim() ? { ref: ref.trim() } : {}), page })
        setItems((prev) => (page === 1 ? r.items : [...prev, ...r.items]))
        setNext(r.next)
      } catch (e) {
        setError((e as Error).message)
      } finally {
        setLoading(false)
      }
    },
    [conn, project, ref],
  )
  useEffect(() => {
    const id = setTimeout(() => void load(1), ref ? 400 : 0)
    return () => clearTimeout(id)
  }, [load, ref])
  useEffect(() => {
    invoke('forge.pushes', { conn, project })
      .then(setPushes)
      .catch(() => setPushes([]))
  }, [conn, project])
  return (
    <>
      {pushes && pushes.length > 0 && (
        <details className="forge-pushes" open>
          <summary>{t('Последние отправки на сервер')}</summary>
          <ul className="forge-list">
            {pushes.slice(0, 15).map((p, i) => (
              <li key={i} className="list-row forge-row small" title={p.after}>
                <i className={`codicon codicon-${PUSH_KIND[p.kind]}`} />
                <span className="ellipsis">
                  {/* без глаголов прошедшего времени: по имени автора пол не определить */}
                  <b>{p.actor}</b>: {p.kind === 'create' ? t('новая ветка') : p.kind === 'delete' ? t('ветка удалена') : p.kind === 'force_push' ? t('принудительная отправка в') : t('отправка в')}{' '}
                  <span className="forge-branch">{p.ref}</span>
                  {p.count ? ` · ${t('коммитов: {n}', { n: p.count })}` : ''}
                  {p.title ? ` · ${p.title}` : ''}
                </span>
                <span className="spacer" />
                <span className="muted">{whenText(p.at)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      <div className="forge-filters">
        <input className="input" placeholder={t('Ветка или тег (пусто — по умолчанию)')} value={ref} onChange={(e) => setRef(e.target.value)} />
        <button className="icon-btn" title={t('Обновить')} onClick={() => void load(1)}>
          <i className={`codicon codicon-${loading ? 'loading codicon-modifier-spin' : 'refresh'}`} />
        </button>
      </div>
      {error && <div className="chat-notice error">{error}</div>}
      <ul className="forge-list">
        {items.map((c) => (
          <CommitRow key={c.sha} conn={conn} project={project} c={c} />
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

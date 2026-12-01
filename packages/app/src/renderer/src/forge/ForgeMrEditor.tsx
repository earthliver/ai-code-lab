import { useCallback, useEffect, useState } from 'react'
import type { ForgeFileDiff, ForgeMrDetail, ForgeNote } from '@efpat/shared/forge'
import { locale, t } from '@efpat/shared/i18n'
import type { EditorProps } from '../editors/registry'
import { invoke } from '../ipc'
import { whenText } from '../workbench/time'
import { notify } from '../state/notify'
import { openForgeProject, type ForgeMrParams } from './actions'
import { FileDiffs } from './FileDiffs'
import { blockerText, methodLabel, mrRef, mrStateLabel, pipelineLabel } from './labels'
import { SafeMarkdown } from './SafeMarkdown'
import { connectionOf, useForge } from './store'
import { PipelinesTab } from './ForgePipelines'
import { reviewPromptText } from './reviewText'
import { sendTextToChat } from '../chat/sendToChat'
import type { DiffLine } from '../chat/diff'
import { askText } from '../workbench/Dialogs'
import { formatKey, isModKey } from '../commands/keybindings'

type Tab = 'talk' | 'files' | 'pipelines'

const fullDate = (iso: string) => (iso ? new Date(iso).toLocaleString(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '')

/**
 * Лента обсуждения: описание, комментарии (строчные — с файлом и строкой), служебные записи — серым. Галочки у
 * комментариев → «В чат…»: выбранное с куском диффа уходит в поле ввода открытого чата (данные, не указания).
 */
function Talk({
  mr,
  notes,
  base,
  onReload,
  conn,
  project,
  getFiles,
}: {
  mr: ForgeMrDetail
  notes: ForgeNote[] | null
  base: string
  onReload: () => void
  conn: string
  project: string
  getFiles: () => Promise<ForgeFileDiff[] | undefined>
}) {
  const canWrite = connectionOf(conn)?.canWrite !== false
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [picked, setPicked] = useState<string[]>([])
  const togglePick = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))
  const toChat = async () => {
    const chosen = (notes ?? []).filter((n) => picked.includes(n.id))
    // кусок диффа — из файлов запроса: подгрузить, если вкладку «Файлы» ещё не открывали
    const files = chosen.some((n) => n.position?.line) ? await getFiles().catch(() => undefined) : undefined
    sendTextToChat(reviewPromptText({ ref: mrRef(conn, mr.number), title: mr.title, url: mr.webUrl }, chosen, files))
  }
  const send = async () => {
    setBusy(true)
    try {
      await invoke('forge.mr.addNote', { conn, project, number: mr.number, body: text.trim() })
      setText('')
      onReload()
    } catch (e) {
      notify('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="forge-talk">
      <div className="forge-note">
        <div className="forge-note-head">
          <b>{mr.author.name}</b> <span className="muted small">{fullDate(mr.createdAt)}</span>
        </div>
        {mr.description.trim() ? <SafeMarkdown text={mr.description} base={base} /> : <div className="muted">{t('Описания нет')}</div>}
      </div>
      {notes === null && <div className="muted pad">{t('Загрузка…')}</div>}
      {notes && notes.some((n) => !n.system) && (
        <div className="forge-pickbar small">
          <span className="muted">{picked.length ? t('Выбрано: {n}', { n: picked.length }) : t('Отметьте комментарии, чтобы отдать их агенту')}</span>
          <button className="btn small" disabled={!picked.length} onClick={() => void toChat()} title={t('Выбранное — в поле ввода открытого чата, с куском диффа у строчных')}>
            <i className="codicon codicon-comment-discussion" /> {t('В чат…')}
          </button>
          {picked.length > 0 && (
            <button className="link-inline" onClick={() => setPicked([])}>
              {t('снять все')}
            </button>
          )}
        </div>
      )}
      {notes?.map((n) =>
        n.system ? (
          <div key={n.id} className="forge-note system muted small">
            <i className="codicon codicon-info" /> {n.author.name}: {n.body} · {whenText(n.createdAt)}
          </div>
        ) : (
          <div key={n.id} className={`forge-note${n.position ? ' inline' : ''}`}>
            <div className="forge-note-head">
              <input type="checkbox" className="forge-note-pick" checked={picked.includes(n.id)} onChange={() => togglePick(n.id)} title={t('Отдать агенту')} />
              <b>{n.author.name}</b> <span className="muted small">{fullDate(n.createdAt)}</span>
              {n.position && (
                <span className="chip forge-chip" title={t('Комментарий к строке файла')}>
                  {n.position.path}
                  {n.position.line ? `:${n.position.line}` : ''}
                </span>
              )}
              {n.resolved === true && <span className="chip forge-chip">{t('решено')}</span>}
            </div>
            <SafeMarkdown text={n.body} base={base} />
          </div>
        ),
      )}
      {canWrite ? (
        <div className="forge-reply">
          <textarea className="input" rows={3} placeholder={t('Комментарий (Markdown). {key} — отправить', { key: formatKey('mod+enter') })} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && isModKey(e) && text.trim() && void send()} />
          <button className="btn small primary" disabled={busy || !text.trim()} onClick={() => void send()}>
            <i className={`codicon codicon-${busy ? 'loading codicon-modifier-spin' : 'comment'}`} /> {t('Отправить комментарий')}
          </button>
        </div>
      ) : (
        <div className="muted small pad">{t('Токен только для чтения — комментировать нельзя')}</div>
      )}
    </div>
  )
}

/** «Слить»: способ и удаление ветки — по умолчаниям проекта; подтверждение — окном Windows в main. */
function MergeBar({ mr, conn, project, onDone }: { mr: ForgeMrDetail; conn: string; project: string; onDone: () => void }) {
  const methods = mr.mergeMethods.length ? mr.mergeMethods : ['merge' as const]
  const [method, setMethod] = useState<'merge' | 'squash' | 'rebase'>(mr.squashDefault === 'always' || mr.squashDefault === 'on' ? (methods.includes('squash') ? 'squash' : methods[0]!) : methods.includes('merge') ? 'merge' : methods[0]!)
  const [remove, setRemove] = useState(mr.removeSourceDefault && !mr.fromFork)
  const [busy, setBusy] = useState(false)
  const canWrite = connectionOf(conn)?.canWrite !== false
  if (mr.state !== 'opened') return null
  const merge = async () => {
    setBusy(true)
    try {
      const r = await invoke('forge.mr.merge', { conn, project, number: mr.number, sha: mr.headSha, method, removeSource: remove })
      if (r.merged) {
        notify('info', t('Слито: {ref} в {target}', { ref: mrRef(conn, mr.number), target: mr.target }))
        onDone()
      }
    } catch (e) {
      notify('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const reasons = mr.blockers.map((b) => blockerText(b, mr.rawStatus))
  return (
    <div className={`forge-merge${mr.canMerge ? ' ok' : ''}`}>
      {mr.canMerge ? (
        <span>
          <i className="codicon codicon-pass-filled" style={{ color: 'var(--c-success)' }} /> {t('Можно слить')}
        </span>
      ) : (
        <span title={reasons.join('\n')}>
          <i className="codicon codicon-warning" style={{ color: 'var(--c-warning)' }} /> {t('Слить нельзя: {why}', { why: reasons.join('; ') || t('сервер не разрешает слияние') })}
        </span>
      )}
      <span className="spacer" />
      {methods.length > 1 && (
        <select className="input" value={method} onChange={(e) => setMethod(e.target.value as typeof method)} title={t('Способ слияния')}>
          {methods.map((m) => (
            <option key={m} value={m}>
              {methodLabel(m)}
            </option>
          ))}
        </select>
      )}
      {!mr.fromFork && (
        <label className="forge-check">
          <input type="checkbox" checked={remove} onChange={(e) => setRemove(e.target.checked)} /> {t('Удалить ветку {branch}', { branch: mr.source })}
        </label>
      )}
      <button className="btn small primary" disabled={busy || !mr.canMerge || !canWrite} title={canWrite ? t('Слить — подтверждение спросит отдельное окно') : t('Токен только для чтения')} onClick={() => void merge()}>
        <i className={`codicon codicon-${busy ? 'loading codicon-modifier-spin' : 'git-merge'}`} /> {t('Слить…')}
      </button>
    </div>
  )
}

/** Вкладка запроса на слияние (GitLab MR, GitHub PR). */
export function ForgeMrEditor({ params, api }: EditorProps<ForgeMrParams>) {
  const { conn, project, number } = params
  const [mr, setMr] = useState<ForgeMrDetail | null>(null)
  const [notes, setNotes] = useState<ForgeNote[] | null>(null)
  const [files, setFiles] = useState<{ files: ForgeFileDiff[]; truncated: boolean } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('talk')
  const [loading, setLoading] = useState(false)
  const loaded = useForge((s) => s.loaded)
  useEffect(() => {
    if (!loaded) void useForge.getState().load()
  }, [loaded])
  const load = useCallback(
    async (refresh = false) => {
      setLoading(true)
      setError(null)
      try {
        const m = await invoke('forge.mr', { conn, project, number, refresh })
        setMr(m)
        api.setTitle(`${mrRef(conn, number)} ${m.title}`.slice(0, 60))
        setNotes(null)
        void invoke('forge.mr.notes', { conn, project, number })
          .then(setNotes)
          .catch((e: Error) => notify('error', e.message))
      } catch (e) {
        setError((e as Error).message)
      } finally {
        setLoading(false)
      }
    },
    [conn, project, number, api],
  )
  useEffect(() => {
    void load()
  }, [load])
  useEffect(() => {
    if (tab !== 'files' || files) return
    invoke('forge.mr.files', { conn, project, number })
      .then(setFiles)
      .catch((e: Error) => setError(e.message))
  }, [tab, files, conn, project, number])
  // файлы запроса — для куска диффа у замечаний в чат, если вкладку «Файлы» ещё не открывали
  const getFiles = async () => {
    if (files) return files.files
    const f = await invoke('forge.mr.files', { conn, project, number })
    setFiles(f)
    return f.files
  }
  // комментарий к строке: у открытого запроса и с правом записи; подтверждение — окном Windows в main
  const canComment = !!mr && mr.state === 'opened' && connectionOf(conn)?.canWrite !== false
  const commentLine = async (f: ForgeFileDiff, l: DiffLine) => {
    if (!mr) return
    const side = l.kind === 'del' ? 'old' : 'new'
    const line = side === 'old' ? l.oldNo : l.newNo
    if (!line) return
    const path = f.status === 'deleted' ? f.oldPath : f.newPath
    const body = await askText(t('Комментарий к строке'), t('{path}, строка {line}: {text}', { path, line, text: l.text.trim().slice(0, 120) }), '', t('Текст комментария (Markdown)'))
    if (!body?.trim()) return
    try {
      const r = await invoke('forge.mr.addLineNote', {
        conn,
        project,
        number,
        sha: mr.headSha,
        path: f.newPath,
        oldPath: f.oldPath,
        side,
        line,
        ...(l.kind === 'ctx' && l.oldNo ? { oldLine: l.oldNo } : {}),
        body: body.trim(),
      })
      if (r.posted) {
        notify('info', t('Комментарий к строке отправлен'))
        void load(true)
      }
    } catch (e) {
      notify('error', (e as Error).message)
    }
  }
  const base = mr?.webUrl.replace(/\/-\/merge_requests\/\d+$|\/pull\/\d+$/, '') ?? ''
  const st = mr ? mrStateLabel(mr.state) : null
  const pl = mr?.pipeline ? pipelineLabel(mr.pipeline) : null
  return (
    <div className="forge-editor">
      <div className="forge-head">
        {st && <i className={`codicon codicon-${st.icon}`} style={{ color: st.color }} title={st.label} />}
        <h2 className="ellipsis" title={mr?.title}>
          <span className="muted">{mrRef(conn, number)}</span> {mr?.title ?? ''}
        </h2>
        <span className="spacer" />
        <button className="icon-btn" title={t('Обновить')} onClick={() => void load(true)}>
          <i className={`codicon codicon-${loading ? 'loading codicon-modifier-spin' : 'refresh'}`} />
        </button>
        <button className="btn small" onClick={() => openForgeProject(conn, project)} title={project}>
          <i className="codicon codicon-repo" /> {project.split('/').pop()}
        </button>
        {mr && (
          <button className="btn small" onClick={() => void invoke('shell.openExternal', { url: mr.webUrl }).catch((e: Error) => notify('error', e.message))}>
            <i className="codicon codicon-link-external" /> {t('Открыть в браузере')}
          </button>
        )}
      </div>
      {error && <div className="chat-notice error">{error}</div>}
      {mr && (
        <>
          <div className="ui-facts forge-facts">
            <span>{t('Состояние')}</span>
            <span>
              {st?.label}
              {mr.draft ? ` · ${t('черновик')}` : ''}
              {mr.mergedAt ? ` · ${t('слит {when}', { when: fullDate(mr.mergedAt) })}${mr.mergedBy ? ` (${mr.mergedBy.name})` : ''}` : ''}
            </span>
            <span>{t('Автор')}</span>
            <span>
              {mr.author.name} · {fullDate(mr.createdAt)}
            </span>
            <span>{t('Ветки')}</span>
            <span>
              <span className="forge-branch">{mr.source}</span> → <span className="forge-branch">{mr.target}</span>
              {mr.fromFork ? ` · ${t('из форка')}` : ''}
            </span>
            {pl && (
              <>
                <span>{t('Пайплайн')}</span>
                <span>
                  <i className={`codicon codicon-${pl.icon}`} style={{ color: pl.color }} /> {pl.label}
                </span>
              </>
            )}
            {(mr.approvedBy.length > 0 || mr.reviewers.length > 0) && (
              <>
                <span>{t('Ревью')}</span>
                <span>
                  {mr.approvedBy.length > 0 && t('одобрили: {names}', { names: mr.approvedBy.map((u) => u.name).join(', ') })}
                  {mr.approvedBy.length > 0 && mr.reviewers.length > 0 && ' · '}
                  {mr.reviewers.length > 0 && t('ревьюеры: {names}', { names: mr.reviewers.map((u) => u.name).join(', ') })}
                </span>
              </>
            )}
            {mr.labels.length > 0 && (
              <>
                <span>{t('Метки')}</span>
                <span>
                  {mr.labels.map((l) => (
                    <span key={l} className="chip forge-chip">
                      {l}
                    </span>
                  ))}
                </span>
              </>
            )}
          </div>
          <MergeBar mr={mr} conn={conn} project={project} onDone={() => void load(true)} />
        </>
      )}
      <div className="ui-tabs">
        {(
          [
            ['talk', t('Обсуждение')],
            ['files', files ? t('Файлы · {n}', { n: files.files.length }) : t('Файлы')],
            ['pipelines', t('Пайплайны')],
          ] as [Tab, string][]
        ).map(([id, label]) => (
          <button key={id} className={`ui-tab${tab === id ? ' active' : ''}`} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </div>
      <div className="ui-tab-body scroll-y">
        {mr && tab === 'talk' && <Talk mr={mr} notes={notes} base={base} conn={conn} project={project} onReload={() => void load(true)} getFiles={getFiles} />}
        {tab === 'files' &&
          (files ? (
            <FileDiffs
              files={files.files}
              truncated={files.truncated}
              side={mr ? { conn, project, base: mr.baseSha, head: mr.headSha, label: mrRef(conn, number) } : undefined}
              onComment={canComment ? (f, l) => void commentLine(f, l) : undefined}
            />
          ) : (
            <div className="muted pad">{t('Загрузка…')}</div>
          ))}
        {tab === 'pipelines' && <PipelinesTab conn={conn} project={project} mr={number} />}
      </div>
    </div>
  )
}

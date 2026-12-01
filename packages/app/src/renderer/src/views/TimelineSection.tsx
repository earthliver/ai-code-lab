import { useEffect, useState } from 'react'
import type { GitCommit } from '@efpat/shared/git'
import { t } from '@efpat/shared/i18n'
import { invoke } from '../ipc'
import { useActiveEditor } from '../state/activeEditor'
import { useLayout } from '../state/layout'
import { historyCall } from '../history/client'
import { openTranscript } from '../history/actions'
import { fullTime, shortTime } from '../history/format'
import { repoOfPath, useGit } from '../git/store'
import { openEditor } from '../editors/registry'
import type { DiffParams } from '../editors/file/DiffEditor'
import { Section } from './Section'

/** Сессия ИИ, правившая файл (history-host: file.sessions). */
interface FileSessionTouch {
  key: string
  title: string
  project: string | null
  ts: number
  tools: string[]
  n: number
}

type Entry =
  | { kind: 'commit'; ts: number; commit: GitCommit; root: string; rel: string }
  | { kind: 'session'; ts: number; session: FileSessionTouch }

const SECTION_ID = 'explorer.timeline'
const fileName = (p: string) => p.split(/[\\/]/).pop() ?? p

function openCommit(e: Extract<Entry, { kind: 'commit' }>): void {
  const c = e.commit
  openEditor(
    'diff',
    {
      kind: 'git',
      root: e.root,
      path: e.rel,
      // у первого коммита родителя нет — сравнение с пустым деревом git не умеет по «хеш^», показываем как есть
      left: c.parents.length ? `${c.hash}^` : c.hash,
      right: c.hash,
      title: `${fileName(e.rel)} (${c.hash.slice(0, 7)})`,
    } satisfies DiffParams,
    { preview: true },
  )
}

/**
 * «Хронология» открытого файла, как в VS Code: коммиты Git (git log --follow) и сессии ИИ, правившие файл
 * (индекс истории, без простых чтений — по кнопке и с ними), одной лентой по времени.
 */
export function TimelineSection() {
  const path = useActiveEditor((s) => s.info?.path)
  const collapsed = useLayout((s) => !!s.collapsed[SECTION_ID])
  const [withReads, setWithReads] = useState(false)
  const [state, setState] = useState<{ path: string; entries: Entry[]; loading: boolean; repo: boolean }>({ path: '', entries: [], loading: false, repo: false })

  useEffect(() => {
    if (!path || collapsed) return
    let alive = true
    setState((s) => ({ ...s, path, loading: true, entries: s.path === path ? s.entries : [] }))
    // при быстром переключении вкладок не опрашиваем каждую
    const timer = window.setTimeout(async () => {
      if (!useGit.getState().repos.length) await useGit.getState().load()
      const repo = repoOfPath(path)
      const [commits, sessions] = await Promise.all([
        repo ? invoke('git.log', { root: repo.root, path, max: 30 }).then((r) => r.commits, () => [] as GitCommit[]) : Promise.resolve([] as GitCommit[]),
        historyCall<FileSessionTouch[]>('file.sessions', { path, includeReads: withReads }).catch(() => [] as FileSessionTouch[]),
      ])
      if (!alive) return
      const rel = repo ? path.slice(repo.root.length + 1).replace(/\\/g, '/') : ''
      const entries: Entry[] = [
        ...commits.map((commit) => ({ kind: 'commit' as const, ts: commit.date, commit, root: repo!.root, rel })),
        ...sessions.map((session) => ({ kind: 'session' as const, ts: session.ts, session })),
      ].sort((a, b) => b.ts - a.ts)
      setState({ path, entries, loading: false, repo: !!repo })
    }, 250)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [path, withReads, collapsed])

  const title = path ? t('Хронология: {name}', { name: fileName(path) }) : t('Хронология')
  return (
    <Section
      id={SECTION_ID}
      title={title}
      actions={
        <button
          className={`icon-btn toggle${withReads ? ' on' : ''}`}
          title={withReads ? t('Сессии, где файл только читали, — показаны') : t('Показать и сессии, где файл только читали')}
          onClick={() => setWithReads((v) => !v)}
        >
          <i className="codicon codicon-eye" />
        </button>
      }
    >
      {!path ? (
        <div className="muted small pad">{t('Откройте файл — здесь появятся его коммиты и сессии ИИ, которые его меняли.')}</div>
      ) : state.entries.length === 0 ? (
        <div className="muted small pad">
          {state.loading
            ? t('Загрузка…')
            : state.repo
              ? t('Ни коммитов, ни сессий ИИ с правками этого файла.')
              : t('Ни коммитов (файл не в репозитории Git), ни сессий ИИ с правками этого файла.')}
        </div>
      ) : (
        <ul className="list timeline">
          {state.entries.map((e) =>
            e.kind === 'commit' ? (
              <li
                key={`c:${e.commit.hash}`}
                className="list-row two-line"
                title={`${e.commit.subject}\n${e.commit.author} · ${fullTime(e.ts)} · ${e.commit.hash.slice(0, 10)}\n${t('Щелчок — изменения файла в этом коммите')}`}
                onClick={() => openCommit(e)}
              >
                <i className="codicon codicon-git-commit" />
                <div className="timeline-text">
                  <span className="ellipsis">{e.commit.subject}</span>
                  <span className="muted small ellipsis">
                    {e.commit.author} · {shortTime(e.ts)}
                  </span>
                </div>
              </li>
            ) : (
              <li
                key={`s:${e.session.key}`}
                className="list-row two-line"
                title={`${e.session.title}\n${e.session.tools.join(', ')} · ${fullTime(e.ts)}\n${t('Щелчок — транскрипт сессии')}`}
                onClick={() => openTranscript({ key: e.session.key, title: e.session.title }, { preview: true })}
              >
                <i className="codicon codicon-sparkle" />
                <div className="timeline-text">
                  <span className="ellipsis">{e.session.title}</span>
                  <span className="muted small ellipsis">
                    {t('ИИ')} · {e.session.tools.join(', ')} · {shortTime(e.ts)}
                  </span>
                </div>
              </li>
            ),
          )}
        </ul>
      )}
    </Section>
  )
}

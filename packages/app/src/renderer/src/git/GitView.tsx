import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react'
import type { GitFileChange, GitRemoteInfo, GitRepoInfo, GitStatus } from '@efpat/shared/git'
import { locale, t } from '@efpat/shared/i18n'
import { Placeholder } from '../views/Section'
import { useLayout } from '../state/layout'
import { fileIcon } from '../files/fileKinds'
import { openEditor } from '../editors/registry'
import { showAnchoredMenu, showContextMenu, type MenuEntry } from '../workbench/ContextMenu'
import { useQuickInput } from '../workbench/quickStore'
import { useActiveEditor } from '../state/activeEditor'
import { whenText } from '../workbench/time'
import { activeRepo, changeCount, useGit } from './store'
import { filterRepos, isFiltered, lastChangeOf, LOCAL_SOURCE, sourceOf, sourcesOf, type RepoPeriod, type RepoSort } from './repoFilter'
import { openForgeProject, openGitServers } from '../forge/actions'
import { invoke } from '../ipc'
import { notify } from '../state/notify'
import { cloneRepository, openServerProject } from '../forge/clone'
import { formatKey, isModKey } from '../commands/keybindings'
import {
  cancelSync,
  commit,
  discard,
  generateMessage,
  openChange,
  openHistory,
  pickBranch,
  stage,
  sync,
  unstage,
  type ChangeGroup,
} from './actions'

const GROUP_TITLE: Record<ChangeGroup, string> = { merge: t('Слияние'), staged: t('Проиндексированные'), changes: t('Изменения'), untracked: t('Неотслеживаемые') }
/** длинные списки (сотни новых файлов) не рисуем целиком */
const MAX_ROWS = 500

const STATE_TEXT: Record<NonNullable<GitStatus['state']>, string> = {
  merging: t('Идёт слияние: разрешите конфликты, проиндексируйте файлы и закоммитьте'),
  rebasing: t('Идёт перебазирование (rebase) — закончите его в терминале'),
  'cherry-picking': t('Идёт cherry-pick: разрешите конфликты и закоммитьте'),
  reverting: t('Идёт revert: разрешите конфликты и закоммитьте'),
}

function letterClass(c: GitFileChange): string {
  return c.kind === 'conflict' ? 'conflict' : c.kind === 'deleted' ? 'deleted' : c.kind === 'added' || c.kind === 'untracked' ? 'added' : c.kind === 'renamed' ? 'renamed' : 'modified'
}

function ChangeRow({ root, c, group }: { root: string; c: GitFileChange; group: ChangeGroup }) {
  const slash = c.path.lastIndexOf('/')
  const file = c.path.slice(slash + 1)
  const dir = slash > 0 ? c.path.slice(0, slash) : ''
  const icon = fileIcon(c.path)
  const actions: ReactNode[] = [
    <button key="open" className="icon-btn row-action" title={t('Открыть файл')} onClick={(e) => (e.stopPropagation(), openEditor('file', { path: c.abs }))}>
      <i className="codicon codicon-go-to-file" />
    </button>,
  ]
  if (group === 'staged')
    actions.push(
      <button key="un" className="icon-btn row-action" title={t('Убрать из индекса')} onClick={(e) => (e.stopPropagation(), void unstage(root, [c.path]))}>
        <i className="codicon codicon-remove" />
      </button>,
    )
  else {
    actions.push(
      <button
        key="discard"
        className="icon-btn row-action"
        title={group === 'untracked' ? t('Удалить (в Корзину)') : t('Отменить изменения')}
        onClick={(e) => (e.stopPropagation(), void discard(root, group === 'untracked' ? [] : [c], group === 'untracked' ? [c] : []))}
      >
        <i className="codicon codicon-discard" />
      </button>,
      <button key="st" className="icon-btn row-action" title={group === 'merge' ? t('Отметить конфликт решённым (проиндексировать)') : t('Проиндексировать')} onClick={(e) => (e.stopPropagation(), void stage(root, [c.path]))}>
        <i className="codicon codicon-add" />
      </button>,
    )
  }
  return (
    <li
      className="list-row git-row"
      title={`${c.path}${c.orig ? ` ← ${c.orig}` : ''}${c.conflict ? ` · ${t('конфликт {kind}', { kind: c.conflict })}` : ''}`}
      onClick={() => openChange(root, c, group)}
      onDoubleClick={() => openChange(root, c, group, {})}
      onContextMenu={(e) =>
        showContextMenu(e, [
          { label: t('Открыть изменения'), run: () => openChange(root, c, group, {}) },
          { label: t('Открыть файл'), run: () => openEditor('file', { path: c.abs }) },
          { label: t('История файла'), run: () => openHistory(root, c.path) },
          { separator: true },
          { label: t('Копировать путь'), run: () => void navigator.clipboard.writeText(c.abs) },
        ])
      }
    >
      <i className={`codicon codicon-${icon.icon}`} style={icon.color ? { color: icon.color } : undefined} />
      <span className={`ellipsis git-name ${c.kind === 'deleted' ? 'struck' : ''}`}>{file}</span>
      {dir && <span className="muted small ellipsis git-dir">{dir}</span>}
      {actions}
      <span className={`git-letter ${letterClass(c)}`}>{c.letter}</span>
    </li>
  )
}

function Group({ root, group, list }: { root: string; group: ChangeGroup; list: GitFileChange[] }) {
  const key = `git:${root.toLowerCase()}:${group}`
  const collapsed = useLayout((s) => !!s.collapsed[key])
  const toggle = useLayout((s) => s.toggleSection)
  if (!list.length) return null
  const paths = list.map((c) => c.path)
  return (
    <div className="git-group">
      <div className="git-group-head" onClick={() => toggle(key)}>
        <i className={`codicon codicon-chevron-${collapsed ? 'right' : 'down'}`} />
        <span className="ellipsis">{GROUP_TITLE[group]}</span>
        <span className="git-group-actions" onClick={(e) => e.stopPropagation()}>
          {group === 'staged' ? (
            <button className="icon-btn" title={t('Убрать всё из индекса')} onClick={() => void unstage(root, paths)}>
              <i className="codicon codicon-remove" />
            </button>
          ) : (
            <>
              {group !== 'merge' && (
                <button
                  className="icon-btn"
                  title={group === 'untracked' ? t('Удалить все новые файлы (в Корзину)') : t('Отменить все изменения')}
                  onClick={() => void discard(root, group === 'untracked' ? [] : list, group === 'untracked' ? list : [])}
                >
                  <i className="codicon codicon-discard" />
                </button>
              )}
              <button className="icon-btn" title={t('Проиндексировать всё')} onClick={() => void stage(root, paths)}>
                <i className="codicon codicon-add" />
              </button>
            </>
          )}
        </span>
        <span className="badge">{list.length}</span>
      </div>
      {!collapsed && (
        <ul className="list">
          {list.slice(0, MAX_ROWS).map((c) => (
            <ChangeRow key={group + c.path} root={root} c={c} group={group} />
          ))}
          {list.length > MAX_ROWS && <li className="muted small pad">{t('…и ещё {n}', { n: list.length - MAX_ROWS })}</li>}
        </ul>
      )}
    </div>
  )
}

function CommitBox({ repo }: { repo: GitRepoInfo }) {
  const root = repo.root
  const draft = useGit((s) => s.drafts[root.toLowerCase()] ?? '')
  const setDraft = useGit((s) => s.setDraft)
  const [busy, setBusy] = useState<'commit' | 'ai' | null>(null)
  const ta = useRef<HTMLTextAreaElement>(null)
  const st = repo.status
  // высота поля — по числу строк, от 2 до 10
  const rows = Math.min(10, Math.max(2, draft.split('\n').length))
  const doCommit = async (o: { amend?: boolean; signoff?: boolean } = {}) => {
    setBusy('commit')
    try {
      await commit(root, o)
    } finally {
      setBusy(null)
    }
  }
  const doAi = async () => {
    setBusy('ai')
    try {
      const text = await generateMessage(root)
      if (text) setDraft(root, text)
    } finally {
      setBusy(null)
    }
  }
  return (
    <div className="git-commit">
      <textarea
        ref={ta}
        className="input git-message"
        rows={rows}
        value={draft}
        placeholder={
          st?.state
            ? t('Сообщение (пусто — стандартное сообщение слияния; {key} — коммит)', { key: formatKey('mod+enter') })
            : t('Сообщение ({key} — коммит в «{branch}»)', { key: formatKey('mod+enter'), branch: st?.head ?? 'HEAD' })
        }
        onChange={(e) => setDraft(root, e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && isModKey(e)) {
            e.preventDefault()
            e.stopPropagation()
            void doCommit()
          }
        }}
      />
      <div className="git-commit-row">
        <button className="btn git-commit-btn" disabled={!!busy} onClick={() => void doCommit()}>
          <i className={`codicon codicon-${busy === 'commit' ? 'loading codicon-modifier-spin' : 'check'}`} /> {t('Закоммитить')}
        </button>
        <button
          className="btn secondary"
          title={t('Ещё: изменить последний коммит, коммит с подписью')}
          disabled={!!busy}
          onClick={(e) =>
            showContextMenu(e, [
              { label: t('Закоммитить'), run: () => void doCommit() },
              { label: t('Закоммитить с подписью (Signed-off-by)'), run: () => void doCommit({ signoff: true }) },
              { separator: true },
              { label: t('Изменить последний коммит (amend)'), run: () => void doCommit({ amend: true }) },
            ])
          }
        >
          <i className="codicon codicon-chevron-down" />
        </button>
        <button className="btn secondary" title={t('Сообщение от ИИ по проиндексированному диффу (без инструментов, сессия не сохраняется)')} disabled={!!busy} onClick={() => void doAi()}>
          <i className={`codicon codicon-${busy === 'ai' ? 'loading codicon-modifier-spin' : 'sparkle'}`} />
        </button>
      </div>
    </div>
  )
}

const branchOf = (st: GitStatus | null) => (st ? (st.head ?? (st.oid ? st.oid.slice(0, 8) : t('нет коммитов'))) : '?')

const SORT_LABEL: Record<RepoSort, string> = {
  changes: t('Сначала с изменениями'),
  recent: t('По последнему изменению'),
  name: t('По названию'),
  source: t('По источнику'),
}
const PERIOD_LABEL: Record<RepoPeriod, string> = {
  any: t('Изменённые когда угодно'),
  day: t('Изменённые за сутки'),
  week: t('Изменённые за 7 дней'),
  month: t('Изменённые за 30 дней'),
  dirty: t('Только с незакоммиченными изменениями'),
}
const sourceLabel = (id: string) => (id === LOCAL_SOURCE ? t('Локальные (без сервера)') : id)
const sourceIcon = (id: string, kind?: 'gitlab' | 'github') => (id === LOCAL_SOURCE ? 'folder' : kind === 'github' ? 'github' : 'cloud')
const ago = (ms: number | null | undefined) => (ms ? whenText(new Date(ms).toISOString()) : '')

/** Коротко для строки списка (полное время — в подсказке): «5 мин», «3 ч», «5 дн.», «14 нояб.», «02.01.20». */
function agoShort(ms: number): string {
  const min = Math.round((Date.now() - ms) / 60_000)
  if (min < 1) return t('только что')
  if (min < 60) return t('{n} мин', { n: min })
  if (min < 24 * 60) return t('{n} ч', { n: Math.floor(min / 60) })
  if (min < 7 * 24 * 60) return t('{n} дн.', { n: Math.floor(min / (24 * 60)) })
  const d = new Date(ms)
  return d.getFullYear() === new Date().getFullYear()
    ? d.toLocaleDateString(locale(), { day: 'numeric', month: 'short' })
    : d.toLocaleDateString(locale(), { day: '2-digit', month: '2-digit', year: '2-digit' })
}

/** Подсказка шапки репозитория: путь, последний коммит и последняя незакоммиченная правка. */
function repoTitle(repo: GitRepoInfo): string {
  const st = repo.status
  return [
    repo.root,
    st?.lastCommitAt ? t('Последний коммит: {when}', { when: ago(st.lastCommitAt) }) : '',
    st?.lastEditAt ? t('Последняя правка файлов: {when}', { when: ago(st.lastEditAt) }) : '',
  ]
    .filter(Boolean)
    .join('\n')
}

/**
 * Над списком репозиториев: быстрый поиск (имя, путь, ветка, сервер), порядок и фильтр по источнику и давности.
 * Порядок и фильтр запоминаются для рабочей области (раскладка), поиск — до конца сеанса.
 */
function RepoFilterBar({ repos }: { repos: GitRepoInfo[] }) {
  const query = useGit((s) => s.query)
  const setQuery = useGit((s) => s.setQuery)
  const f = useLayout((s) => s.gitFilter)
  const setF = (patch: Partial<typeof f>) => useLayout.setState((s) => ({ gitFilter: { ...s.gitFilter, ...patch } }))
  const filtered = !!f.source || f.period !== 'any'
  const sortMenu = (anchor: HTMLElement) =>
    showAnchoredMenu(
      anchor,
      (Object.keys(SORT_LABEL) as RepoSort[]).map((k) => ({ label: SORT_LABEL[k], checked: f.sort === k, run: () => setF({ sort: k }) })),
      { align: 'end' },
    )
  const filterMenu = (anchor: HTMLElement) =>
    showAnchoredMenu(
      anchor,
      [
        { label: t('Все источники'), checked: !f.source, run: () => setF({ source: '' }) },
        ...sourcesOf(repos).map((s) => ({ label: `${sourceLabel(s.id)} · ${s.count}`, checked: f.source === s.id, run: () => setF({ source: s.id }) })),
        { separator: true as const },
        ...(Object.keys(PERIOD_LABEL) as RepoPeriod[]).map((k) => ({ label: PERIOD_LABEL[k], checked: f.period === k, run: () => setF({ period: k }) })),
        ...(filtered ? [{ separator: true as const }, { label: t('Сбросить фильтр'), icon: 'clear-all', run: () => setF({ source: '', period: 'any' }) }] : []),
      ],
      { align: 'end' },
    )
  const filterTitle = [t('Фильтр: источник и давность изменений'), f.source ? sourceLabel(f.source) : '', f.period !== 'any' ? PERIOD_LABEL[f.period] : ''].filter(Boolean).join('\n')
  return (
    <div className="view-actions git-filter">
      <div className="filter-box">
        <i className="codicon codicon-search" />
        <input
          className="input"
          placeholder={t('Найти репозиторий')}
          title={t('Имя, путь, ветка или сервер; несколько слов — все сразу. Esc — очистить')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && query) {
              e.stopPropagation()
              setQuery('')
            }
          }}
        />
        {query && (
          <button className="icon-btn" title={t('Очистить')} onClick={() => setQuery('')}>
            <i className="codicon codicon-close" />
          </button>
        )}
      </div>
      <button className={`icon-btn toggle${f.sort !== 'changes' ? ' on' : ''}`} title={t('Порядок: {sort}', { sort: SORT_LABEL[f.sort] })} onClick={(e) => sortMenu(e.currentTarget)}>
        <i className="codicon codicon-list-ordered" />
      </button>
      <button className={`icon-btn toggle${filtered ? ' on' : ''}`} title={filterTitle} onClick={(e) => filterMenu(e.currentTarget)}>
        <i className={`codicon codicon-${filtered ? 'filter-filled' : 'filter'}`} />
      </button>
    </div>
  )
}

/** Выбор репозитория для формы коммита: сначала с изменениями. */
function pickCommitRepo(repos: GitRepoInfo[], current: string): void {
  const sorted = [...repos].sort((a, b) => changeCount(b.status) - changeCount(a.status) || a.name.localeCompare(b.name))
  useQuickInput.getState().showPick({
    placeholder: t('Репозиторий для коммита'),
    activeId: current,
    items: sorted.map((r) => {
      const n = changeCount(r.status)
      return {
        id: r.root,
        label: r.name,
        description: `${branchOf(r.status)}${n ? ` · ${t('изменений {n}', { n })}` : ''}`,
        detail: r.root,
        icon: 'repo',
        run: () => useGit.getState().setActiveRoot(r.root),
      }
    }),
  })
}

/**
 * Одна форма коммита наверху панели — для активного репозитория (а не форма в каждом из десятков).
 * Активный — тот, с которым работали (щелчок, индексация, дифф), или выбранный списком над формой.
 */
function CommitPane({ repo, many }: { repo: GitRepoInfo; many: boolean }) {
  const n = changeCount(repo.status)
  return (
    <div className="git-commit-pane">
      {many && (
        <button className="git-active-repo" title={`${t('Коммит в {root}', { root: repo.root })}\n${t('Щелчок — выбрать другой репозиторий')}`} onClick={() => pickCommitRepo(useGit.getState().repos, repo.root)}>
          <i className="codicon codicon-repo" />
          <span className="ellipsis git-repo-name">{repo.name}</span>
          <span className="muted small ellipsis">
            {branchOf(repo.status)}
            {n ? ` · ${t('изменений {n}', { n })}` : ''}
          </span>
          <i className="codicon codicon-chevron-down" />
        </button>
      )}
      <CommitBox key={repo.root} repo={repo} />
    </div>
  )
}

/**
 * Метка «внешний»: удалённый репозиторий на сервере (GitLab, GitHub, любой git по сети). У локальных — нет.
 * `short` — в шапке репозитория (только хост), в панели инструментов — со словом «внешний».
 */
function ExternalChip({ remote, short }: { remote: GitRemoteInfo; short?: boolean }) {
  const title = [
    t('Внешний репозиторий: {url}', { url: remote.url }),
    remote.name !== 'origin' ? t('Удалённый: {name}', { name: remote.name }) : '',
    remote.others > 0 ? t('Ещё удалённых: {n}', { n: remote.others }) : '',
    remote.connectionId ? '' : t('Щелчок — подключить сервер в «Аккаунтах»: запросы на слияние, ветки и пайплайны'),
  ]
    .filter(Boolean)
    .join('\n')
  // с подключением — вкладка проекта на сервере, без него — «Аккаунты» → «Git-серверы»
  const open = (e: { stopPropagation(): void }) => {
    e.stopPropagation()
    if (remote.connectionId) openForgeProject(remote.connectionId, remote.path)
    else openGitServers()
  }
  const menu = (e: { clientX: number; clientY: number; preventDefault(): void; stopPropagation(): void }) => {
    e.preventDefault()
    e.stopPropagation()
    const conn = remote.connectionId
    const web = remote.protocol === 'ssh' || remote.protocol === 'git' ? `https://${remote.host}/${remote.path}` : remote.url.replace(/\.git$/, '')
    const server: MenuEntry[] = conn
      ? [
            { label: t('Файлы на сервере'), icon: 'files', run: () => openForgeProject(conn, remote.path, 'files') },
            { label: t('Запросы на слияние'), icon: 'git-pull-request', run: () => openForgeProject(conn, remote.path, 'mrs') },
            { label: t('Ветки'), icon: 'git-branch', run: () => openForgeProject(conn, remote.path, 'branches') },
            { label: t('Коммиты'), icon: 'git-commit', run: () => openForgeProject(conn, remote.path, 'commits') },
            { label: t('Пайплайны'), icon: 'rocket', run: () => openForgeProject(conn, remote.path, 'pipelines') },
          { separator: true },
        ]
      : [{ label: t('Подключить сервер…'), icon: 'plug', run: () => openGitServers() }, { separator: true }]
    showContextMenu(e, [
      ...server,
      { label: t('Открыть в браузере'), icon: 'link-external', run: () => void invoke('shell.openExternal', { url: web }).catch((err: Error) => notify('error', err.message)) },
      { label: t('Скопировать адрес'), icon: 'copy', run: () => void navigator.clipboard.writeText(remote.url) },
    ])
  }
  return (
    <span className={`chip git-external${remote.connectionId ? ' linked' : ''}`} title={title} onClick={open} onContextMenu={menu}>
      <i className={`codicon codicon-${remote.kind === 'github' ? 'github' : 'cloud'}`} />
      <span className="ellipsis">{short ? remote.host : t('внешний · {host}', { host: remote.host })}</span>
    </span>
  )
}

function UnsafeRepo({ repo }: { repo: GitRepoInfo }) {
  const trust = useGit((s) => s.trust)
  return (
    <div className="git-repo" title={repo.root}>
      <div className="git-repo-head">
        <i className="codicon codicon-shield" />
        <span className="ellipsis git-repo-name">{repo.name}</span>
        <span className="muted small">{t('не доверенный')}</span>
        {repo.remote && <ExternalChip remote={repo.remote} short />}
      </div>
      <div className="git-repo-body">
        <div className="git-op small warning">
          {t('В .git/config этого репозитория есть исполняемые настройки ({keys}). Git на нём не запускается, пока вы не подтвердите доверие.', {
            keys: (repo.unsafeReasons ?? []).join(', '),
          })}
        </div>
        <button className="btn small" onClick={() => void trust(repo.root)}>
          <i className="codicon codicon-shield" /> {t('Доверять этому репозиторию')}
        </button>
      </div>
    </div>
  )
}

function RepoBlock({ repo, single, active, showWhen }: { repo: GitRepoInfo; single: boolean; active: boolean; showWhen?: boolean }) {
  const key = `git:${repo.root.toLowerCase()}`
  const collapsedFlag = useLayout((s) => s.collapsed[key])
  const toggle = useLayout((s) => s.toggleSection)
  const setActiveRoot = useGit((s) => s.setActiveRoot)
  // селектор возвращает сам объект стора (стабильная ссылка), фильтр — уже в рендере
  const allOps = useGit((s) => s.ops)
  const ops = Object.values(allOps).filter((o) => o.root.toLowerCase() === repo.root.toLowerCase())
  const st = repo.status
  const count = changeCount(st)
  // по умолчанию раскрыты репозитории с изменениями
  const collapsed = single ? false : (collapsedFlag ?? count === 0)
  const branch = branchOf(st)
  const ab = st && (st.ahead || st.behind) ? `${st.behind ? ` ↓${st.behind}` : ''}${st.ahead ? ` ↑${st.ahead}` : ''}` : ''
  return (
    // любая работа с репозиторием (щелчок, индексация, дифф) делает его активным для формы коммита
    <div className={`git-repo${active && !single ? ' active' : ''}`} onPointerDown={() => setActiveRoot(repo.root)}>
      {!single && (
        <div className="git-repo-head" title={repoTitle(repo)} onClick={() => useLayout.setState((s) => ({ collapsed: { ...s.collapsed, [key]: !collapsed } }))}>
          <i className={`codicon codicon-chevron-${collapsed ? 'right' : 'down'}`} />
          <i className="codicon codicon-repo" />
          <span className="ellipsis git-repo-name">{repo.name}</span>
          <span className="muted small ellipsis">
            {branch}
            {ab}
          </span>
          {/* порядок «по последнему изменению» — видно, когда */}
          {showWhen && lastChangeOf(repo) && <span className="muted small git-when">{agoShort(lastChangeOf(repo)!)}</span>}
          {repo.remote && <ExternalChip remote={repo.remote} short />}
          {count > 0 && <span className="badge">{count}</span>}
        </div>
      )}
      {!collapsed && (
        <div className="git-repo-body">
          <div className="git-toolbar">
            <button className="link-inline git-branch" title={t('Ветка: переключить или создать')} onClick={() => void pickBranch(repo.root)}>
              <i className="codicon codicon-git-branch" /> {branch}
              {st?.upstream ? <span className="muted"> → {st.upstream}</span> : null}
            </button>
            {/* шапки у единственного репозитория нет — метка «внешний» здесь видна всегда */}
            {repo.remote && <ExternalChip remote={repo.remote} />}
            <span className="spacer" />
            <button className="icon-btn" title={`${t('Получить и слить (pull)')}${st?.behind ? ` — ${t('позади на {n}', { n: st.behind })}` : ''}`} onClick={() => void sync(repo.root, 'pull')}>
              <i className="codicon codicon-arrow-down" />
              {st?.behind ? <span className="small">{st.behind}</span> : null}
            </button>
            <button className="icon-btn" title={`${t('Отправить (push)')}${st?.ahead ? ` — ${t('впереди на {n}', { n: st.ahead })}` : ''}`} onClick={() => void sync(repo.root, 'push')}>
              <i className="codicon codicon-arrow-up" />
              {st?.ahead ? <span className="small">{st.ahead}</span> : null}
            </button>
            <button className="icon-btn" title={t('Получить (fetch)')} onClick={() => void sync(repo.root, 'fetch')}>
              <i className="codicon codicon-cloud-download" />
            </button>
            {repo.remote?.connectionId && (
              <button className="icon-btn" title={t('Запросы на слияние на сервере')} onClick={() => openForgeProject(repo.remote!.connectionId!, repo.remote!.path)}>
                <i className="codicon codicon-git-pull-request" />
              </button>
            )}
            <button className="icon-btn" title={t('История коммитов')} onClick={() => openHistory(repo.root)}>
              <i className="codicon codicon-history" />
            </button>
          </div>
          {ops.map((o) => (
            <div key={o.opId} className="git-op small">
              <i className="codicon codicon-loading codicon-modifier-spin" />
              <span className="ellipsis">{o.text}</span>
              <button className="link-inline" onClick={() => cancelSync(o.opId)}>
                {/* «Отменить» занят «Undo» (меню «Правка») — у отмены операции своя строка */}
                {t('Отмена')}
              </button>
            </div>
          ))}
          {repo.error && <div className="git-op small error">{repo.error}</div>}
          {st?.state && <div className="git-op small warning">{STATE_TEXT[st.state]}</div>}
          {st && (
            <>
              <Group root={repo.root} group="merge" list={st.merge} />
              <Group root={repo.root} group="staged" list={st.staged} />
              <Group root={repo.root} group="changes" list={st.changes} />
              <Group root={repo.root} group="untracked" list={st.untracked} />
              {count === 0 && <div className="muted small pad">{t('Изменений нет')}</div>}
            </>
          )}
        </div>
      )}
    </div>
  )
}

/** Боковая панель «Git»: все репозитории рабочей области (в `apps\` их десятки). */
/** Клоны в работе: репозитория ещё нет — строки прогресса над списком, с отменой. */
function CloneOps() {
  const allOps = useGit((s) => s.ops)
  const ops = Object.values(allOps).filter((o) => o.op === 'clone')
  if (!ops.length) return null
  return (
    <div className="git-clone-ops">
      {ops.map((o) => (
        <div key={o.opId} className="git-op small" title={o.root}>
          <i className="codicon codicon-loading codicon-modifier-spin" />
          <span className="ellipsis">
            {t('Клон {name}:', { name: o.root.split(/[\\/]/).pop() ?? '' })} {o.text}
          </span>
          <button className="link-inline" onClick={() => cancelSync(o.opId)}>
            {t('Отмена')}
          </button>
        </div>
      ))}
    </div>
  )
}

/** Заголовок группы в порядке «по источнику»: локальные или сервер, число репозиториев. */
function SourceHead({ id, kind, count }: { id: string; kind?: 'gitlab' | 'github'; count: number }) {
  return (
    <div className="git-source-head">
      <i className={`codicon codicon-${sourceIcon(id, kind)}`} />
      <span className="ellipsis">{sourceLabel(id)}</span>
      <span className="muted">· {count}</span>
    </div>
  )
}

export function GitView() {
  const { repos, loading, error, load, activeRoot, query, setQuery } = useGit()
  const gitFilter = useLayout((s) => s.gitFilter)
  const editorPath = useActiveEditor((s) => s.info?.path)
  useEffect(() => {
    if (!repos.length) void load()
  }, [repos.length, load])
  // недоверенные — отдельно (git на них не запускается); поиск, фильтр и порядок — repoFilter.ts
  const safe = repos.filter((r) => !r.unsafe)
  const unsafe = repos.filter((r) => r.unsafe)
  const f = { ...gitFilter, query }
  const sorted = filterRepos(safe, f)
  const shownUnsafe = filterRepos(unsafe, { ...f, sort: 'name' })
  const shown = sorted.length + shownUnsafe.length
  const filtered = isFiltered(f)
  const groups = f.sort === 'source' ? sourcesOf(sorted) : null
  const active = activeRepo(safe, activeRoot, editorPath)
  return (
    <div className="view git-view">
      <div className="view-actions">
        <span className="muted small ellipsis" style={{ flex: 1, paddingLeft: 8 }}>
          {repos.length > 1 ? (filtered ? t('Показано {n} из {total}', { n: shown, total: repos.length }) : t('Репозиториев: {n}', { n: repos.length })) : ''}
        </span>
        <button className="icon-btn" title={t('Открыть проект на сервере… — файлы, запросы и ветки без клонирования')} onClick={() => void openServerProject()}>
          <i className="codicon codicon-remote-explorer" />
        </button>
        <button className="icon-btn" title={t('Клонировать репозиторий…')} onClick={() => void cloneRepository()}>
          <i className="codicon codicon-repo-clone" />
        </button>
        <button className="icon-btn" title={t('Обновить и найти репозитории заново')} onClick={() => void load(true)}>
          <i className={`codicon codicon-${loading ? 'loading codicon-modifier-spin' : 'refresh'}`} />
        </button>
      </div>
      {error && <div className="muted small pad">{error}</div>}
      {!loading && repos.length === 0 && (
        <>
          <Placeholder icon="source-control" title={t('Репозиториев нет')} text={t('В папках рабочей области не найдено репозиториев Git (поиск — на два уровня вглубь).')} />
          <div className="pad">
            <button className="btn small" onClick={() => void cloneRepository()}>
              <i className="codicon codicon-repo-clone" /> {t('Клонировать репозиторий…')}
            </button>{' '}
            <button className="btn small" onClick={() => void openServerProject()}>
              <i className="codicon codicon-remote-explorer" /> {t('Открыть проект на сервере…')}
            </button>
          </div>
        </>
      )}
      <CloneOps />
      {active && <CommitPane repo={active} many={safe.length > 1} />}
      {repos.length > 1 && <RepoFilterBar repos={repos} />}
      <div className="scroll-y git-repos">
        {sorted.map((r, i) => {
          const src = sourceOf(r)
          const head = groups && (i === 0 || sourceOf(sorted[i - 1]!) !== src) ? groups.find((g) => g.id === src) : undefined
          return (
            <Fragment key={r.root}>
              {head && <SourceHead id={head.id} kind={head.kind} count={head.count} />}
              <RepoBlock repo={r} single={safe.length === 1} active={r === active} showWhen={f.sort === 'recent'} />
            </Fragment>
          )
        })}
        {shownUnsafe.map((r) => (
          <UnsafeRepo key={r.root} repo={r} />
        ))}
        {repos.length > 0 && shown === 0 && (
          <div className="muted small pad">
            {t('Ничего не найдено')}.{' '}
            <button
              className="link-inline"
              onClick={() => {
                setQuery('')
                useLayout.setState((s) => ({ gitFilter: { ...s.gitFilter, source: '', period: 'any' } }))
              }}
            >
              {t('Сбросить поиск и фильтр')}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

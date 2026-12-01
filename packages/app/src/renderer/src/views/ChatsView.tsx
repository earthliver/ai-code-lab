import { useEffect, useMemo, useState, type ReactElement } from 'react'
import type { IDockviewPanel } from 'dockview-react'
import type { FeedItem, SavedSearch, SessionMeta } from '@efpat/shared/history'
import { t, tp } from '@efpat/shared/i18n'
import { Section } from './Section'
import { useDockPanels } from './useDockPanels'
import { historyCall, useHistory } from '../history/client'
import { openSearch, openSession, openTranscript, sessionMenu, type TranscriptParams } from '../history/actions'
import { dateBucket, fmtNum, projectName, sessionIcon, shortTime } from '../history/format'
import { showContextMenu } from '../workbench/ContextMenu'
import { executeCommand } from '../commands/registry'
import { getChat, useChats } from '../chat/store'
import { attentionOf } from '../chat/attention'
import { AttnBadge } from '../chat/AttnBadge'
import type { ChatParams } from '../editors/chat/ChatEditor'
import type { PanelMeta } from '../editors/registry'
import { basename } from '../files/paths'
import { useSections } from '../state/sections'
import { formatKey } from '../commands/keybindings'

/** Чат вкладки: сама вкладка чата или транскрипт, в котором сессию продолжают (поле ввода под историей). */
function chatOf(p: IDockviewPanel): ChatParams | undefined {
  const m = p.params as (PanelMeta & Partial<ChatParams> & Partial<TranscriptParams>) | undefined
  if (m?.__type === 'chat') return m as ChatParams
  return m?.__type === 'transcript' ? m.chat : undefined
}
const isChat = (p: IDockviewPanel) => !!chatOf(p)

const STATE: Record<string, string> = {
  starting: t('запуск'),
  idle: t('готов'),
  running: t('работает'),
  requires_action: t('ждёт ответа'),
  hibernated: t('спит'),
  closed: t('остановлен'),
}

/** Вкладка чата, в которой открыта сессия (по id журнала Claude Code или чата приложения), — без форков. */
function openChatOf(panels: IDockviewPanel[], nativeId: string | null): IDockviewPanel | undefined {
  if (!nativeId) return undefined
  return panels.find((p) => {
    const c = chatOf(p)
    return !!c && !c.fork && (c.nativeId === nativeId || getChat(c.chatId).info?.nativeId === nativeId)
  })
}

/**
 * Панель «Чаты»: чаты приложения и вся история Claude Code в одном месте — открытые чаты, живые сессии CLI и
 * VS Code, сессии по проектам и датам, лента запросов, сохранённые поиски. Сессия, открытая во вкладке чата,
 * помечена и по щелчку открывает чат, а не транскрипт.
 */
export function ChatsView() {
  useChats((s) => s.version)
  const { panels: chatPanels, active } = useDockPanels(isChat)
  const version = useHistory((s) => s.version)
  const live = useHistory((s) => s.live)
  const progress = useHistory((s) => s.progress)
  const [filter, setFilter] = useState('')
  const [sessions, setSessions] = useState<SessionMeta[]>([])
  const [feed, setFeed] = useState<FeedItem[]>([])
  const [saved, setSaved] = useState<SavedSearch[]>([])
  const [tags, setTags] = useState<{ name: string; count: number }[]>([])
  const [byProject, setByProject] = useState(true)
  const [starredOnly, setStarredOnly] = useState(false)
  const [tag, setTag] = useState<string | null>(null)

  // скрытые разделы данных не запрашивают: журналы меняются каждую секунду, а список сессий и лента — самое тяжёлое
  // на панели (названия сессий нужны и «Живым сессиям»)
  const hidden = useSections((s) => s.hidden)
  const needSessions = !hidden.includes('history.sessions') || !hidden.includes('history.live')
  const needFeed = !hidden.includes('history.feed')
  const hasSaved = saved.length > 0 || tags.length > 0

  useEffect(() => {
    const timer = setTimeout(() => {
      if (needSessions)
        void historyCall<{ sessions: SessionMeta[] }>('sessions.list', { filter, starredOnly, tag: tag ?? undefined, limit: 2000 }).then((r) => setSessions(r.sessions))
      if (needFeed) void historyCall<FeedItem[]>('feed', { filter, limit: 300 }).then(setFeed)
    }, filter ? 150 : 0)
    return () => clearTimeout(timer)
  }, [version, filter, starredOnly, tag, needSessions, needFeed])
  useEffect(() => {
    void historyCall<SavedSearch[]>('saved.list').then(setSaved)
    void historyCall<{ name: string; count: number }[]>('user.allTags').then(setTags)
  }, [version])

  const sessionByKey = useMemo(() => new Map(sessions.map((s) => [s.key, s])), [sessions])
  const indexing = progress && progress.phase !== 'idle' && progress.phase !== 'update'
  // живые сессии, уже открытые здесь вкладкой чата, второй раз не показываем
  const liveOutside = live.filter((l) => !openChatOf(chatPanels, l.sessionId))
  // остаток высоты берёт первый показанный из этих разделов (обычно «Сессии»); «Живые сессии» и «Сохранённые
  // поиски» рисуются, только когда в них что-то есть
  const growId = [
    'history.sessions',
    'history.feed',
    ...(liveOutside.length > 0 ? ['history.live'] : []),
    ...(hasSaved ? ['history.saved'] : []),
    'chats.open',
  ].find((id) => !hidden.includes(id))

  return (
    <div className="view history-view">
      <div className="view-actions chats-actions">
        <button className="btn primary" onClick={() => void executeCommand('chat.new')}>
          <i className="codicon codicon-add" /> <span className="btn-label">{t('Новый чат')}</span>
        </button>
        <button className="btn" title={t('Новый чат в другой папке')} onClick={() => void executeCommand('chat.newInFolder')}>
          <i className="codicon codicon-folder-opened" />
        </button>
        <button className="btn" title={t('Новый чат с аккаунтом…')} onClick={() => void executeCommand('chat.newWith')}>
          <i className="codicon codicon-account" />
        </button>
        <button className="btn" title={t('Новый чат в отдельной ветке (git worktree)…')} onClick={() => void executeCommand('chat.newInWorktree')}>
          <i className="codicon codicon-git-branch" />
        </button>
        <button className="btn" title={t('Новый терминал ({key})', { key: formatKey('ctrl+shift+`') })} onClick={() => void executeCommand('terminal.new')}>
          <i className="codicon codicon-terminal" />
        </button>
      </div>
      <div className="view-actions">
        <div className="filter-box">
          <i className="codicon codicon-filter" />
          <input
            className="input"
            placeholder={t('Фильтр (Enter — поиск по всему)')}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && filter.trim()) openSearch(filter.trim())
              if (e.key === 'Escape') setFilter('')
            }}
          />
        </div>
        <button className="icon-btn" title={t('Поиск по истории ({key})', { key: formatKey('mod+shift+f') })} onClick={() => openSearch(filter.trim())}>
          <i className="codicon codicon-search" />
        </button>
      </div>
      {indexing && (
        <div className="index-progress small">
          <i className="codicon codicon-loading codicon-modifier-spin" />
          {progress.phase === 'quick' ? t('Собираю список сессий…') : t('Индексирую журналы: {done} из {total}', { done: progress.filesDone, total: progress.filesTotal })}
          <div className="bar">
            <div style={{ width: `${progress.filesTotal ? (100 * progress.filesDone) / progress.filesTotal : 0}%` }} />
          </div>
        </div>
      )}

      <Section id="chats.open" title={t('Открытые чаты · {n}', { n: chatPanels.length })} grow={growId === 'chats.open'}>
        {chatPanels.length === 0 ? (
          <div className="muted small pad">{t('Открытых чатов нет — начните новый или продолжите сессию из списка ниже.')}</div>
        ) : (
          <ul className="list chats-open-list">
            {chatPanels.map((p) => {
              const params = chatOf(p)!
              const chat = getChat(params.chatId)
              const state = chat.builder.state
              const attn = attentionOf(chat)
              return (
                <li
                  key={p.id}
                  className={`list-row two-line${p.id === active ? ' active' : ''}`}
                  onClick={() => p.api.setActive()}
                  title={attn ? (attn.kind === 'done' ? `${params.cwd}\n\n${attn.text}` : `${params.cwd}\n\n${t('Требуется ваше внимание')}: ${attn.text}`) : params.cwd}
                >
                  <i className={`codicon codicon-${state === 'running' ? 'loading codicon-modifier-spin' : state === 'requires_action' ? 'bell-dot' : 'comment-discussion'}`} />
                  <div className="ellipsis">
                    <div className="ellipsis">{p.title}</div>
                    <div className="muted small ellipsis">
                      {basename(params.cwd)} · {attn?.kind === 'error' ? t('ошибка') : attn?.kind === 'done' ? t('ответил') : (STATE[state] ?? state)}
                    </div>
                  </div>
                  {attn && <AttnBadge kind={attn.kind} className="chats-open-attn" />}
                </li>
              )
            })}
          </ul>
        )}
      </Section>

      {liveOutside.length > 0 && (
        <Section id="history.live" title={t('Живые сессии CLI и VS Code · {n}', { n: liveOutside.length })} grow={growId === 'history.live'}>
          <ul className="list chats-open-list">
            {liveOutside.map((l) => {
              const meta = sessionByKey.get(l.key)
              return (
                <li key={l.pid} className="list-row two-line" title={l.cwd ?? ''} onClick={() => openTranscript({ key: l.key, title: meta?.title })}>
                  <i className={`codicon codicon-${l.status === 'busy' ? 'loading codicon-modifier-spin' : 'circle-filled'} live-dot`} />
                  <div className="ellipsis">
                    <div className="ellipsis">{meta?.title ?? l.name ?? l.sessionId.slice(0, 8)}</div>
                    <div className="muted small ellipsis">
                      {projectName(l.cwd)} · {l.entrypoint?.includes('vscode') ? 'VS Code' : l.entrypoint === 'cli' ? t('терминал') : (l.entrypoint ?? '')}
                      {l.status ? ` · ${l.status === 'busy' ? t('работает') : l.status === 'idle' ? t('ждёт') : l.status}` : ''}
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
        </Section>
      )}

      <Section
        id="history.sessions"
        title={t('Сессии · {n}', { n: fmtNum(sessions.length) })}
        grow={growId === 'history.sessions'}
        actions={
          <>
            <button className={`icon-btn toggle${starredOnly ? ' on' : ''}`} title={t('Только со звездой')} onClick={() => setStarredOnly((v) => !v)}>
              <i className={`codicon codicon-${starredOnly ? 'star-full' : 'star-empty'}`} />
            </button>
            <button className={`icon-btn toggle${byProject ? ' on' : ''}`} title={t('Группировать по проектам')} onClick={() => setByProject((v) => !v)}>
              <i className="codicon codicon-folder-library" />
            </button>
            <button className="icon-btn" title={t('Переиндексировать всё')} onClick={() => void historyCall('reindex')}>
              <i className="codicon codicon-refresh" />
            </button>
          </>
        }
      >
        {tag && (
          <div className="tag-filter small">
            <span className="chip">{tag}</span>
            <button className="link-inline" onClick={() => setTag(null)}>
              {t('сбросить')}
            </button>
          </div>
        )}
        <SessionTree sessions={sessions} byProject={byProject} chatPanels={chatPanels} />
      </Section>

      <Section id="history.feed" title={t('Лента запросов')} grow={growId === 'history.feed'}>
        <div className="feed-list">
          {feed.length === 0 && <div className="muted small pad">{filter ? t('Ничего не найдено') : t('Запросов пока нет')}</div>}
          {feed.map((f) => (
            <div key={f.id} className="feed-row" title={f.text} onClick={() => openTranscript({ key: f.session, focusUuid: f.uuid, title: f.title }, { preview: true })}>
              <div className="feed-text">{f.text.replace(/\s+/g, ' ').slice(0, 220)}</div>
              <div className="muted small ellipsis">
                {shortTime(f.ts)} · {projectName(f.project)}
                {f.kind === 'queued_prompt' ? ` · ${t('в очереди')}` : ''}
              </div>
            </div>
          ))}
        </div>
      </Section>

      {hasSaved && (
        <Section id="history.saved" title={t('Сохранённые поиски и теги')} grow={growId === 'history.saved'}>
          <ul className="list">
            {saved.map((s) => (
              <li
                key={s.id}
                className="list-row"
                title={s.query}
                onClick={() => openSearch(s.query)}
                onContextMenu={(e) =>
                  showContextMenu(e, [
                    { label: t('Искать'), icon: 'search', run: () => openSearch(s.query) },
                    {
                      label: t('Удалить'),
                      icon: 'trash',
                      run: async () => {
                        await historyCall('saved.delete', { id: s.id })
                        useHistory.setState((st) => ({ version: st.version + 1 }))
                      },
                    },
                  ])
                }
              >
                <i className="codicon codicon-search-fuzzy" />
                <span className="ellipsis">{s.name}</span>
              </li>
            ))}
            {tags.map((tg) => (
              <li key={tg.name} className={`list-row${tag === tg.name ? ' active' : ''}`} onClick={() => setTag(tag === tg.name ? null : tg.name)}>
                <i className="codicon codicon-tag" />
                <span className="ellipsis">{tg.name}</span>
                <span className="muted small">{tg.count}</span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  )
}

function SessionRow({ s, indent, chat }: { s: SessionMeta; indent: number; chat?: IDockviewPanel }) {
  // щелчок — вкладка чата этой сессии (уже открытая — она же); транскрипт — где чат не открыть (см. openSession)
  const open = (preview: boolean) => void openSession(s, preview)
  return (
    <div
      className={`session-row${chat ? ' in-chat' : ''}`}
      style={{ paddingLeft: indent }}
      title={`${s.title}\n${s.cwd ?? ''}\n${tp(s.nPrompts, '{n} запрос|{n} запроса|{n} запросов')}${chat ? `\n${t('Открыта во вкладке чата')}` : ''}`}
      onClick={() => open(true)}
      onDoubleClick={() => open(false)}
      onContextMenu={(e) => showContextMenu(e, sessionMenu(s))}
    >
      {s.starred ? <i className="codicon codicon-star-full starred" /> : <i className={`codicon codicon-${sessionIcon(s)}`} />}
      <span className="ellipsis session-title">{s.title}</span>
      {chat && <i className="codicon codicon-comment-discussion in-chat-mark" title={t('Открыта во вкладке чата')} />}
      <span className="muted small session-time">{shortTime(s.updatedAt)}</span>
    </div>
  )
}

/** Дерево сессий: проект → дата (Сегодня / Вчера / неделя / месяцы) → сессии; или просто по датам. */
function SessionTree({ sessions, byProject, chatPanels }: { sessions: SessionMeta[]; byProject: boolean; chatPanels: IDockviewPanel[] }) {
  const [closed, setClosed] = useState<Record<string, boolean>>({})
  const groups = useMemo(() => {
    if (!byProject) return null
    const m = new Map<string, SessionMeta[]>()
    for (const s of sessions) {
      const p = s.project ?? ''
      const list = m.get(p) ?? []
      list.push(s)
      m.set(p, list)
    }
    return [...m.entries()].sort((a, b) => (b[1][0]?.updatedAt ?? 0) - (a[1][0]?.updatedAt ?? 0))
  }, [sessions, byProject])

  const byDate = (list: SessionMeta[], indent: number) => {
    const out: ReactElement[] = []
    let last = ''
    for (const s of list) {
      const b = dateBucket(s.updatedAt ?? s.startedAt)
      if (b !== last) {
        out.push(
          <div key={`b:${s.key}`} className="date-bucket muted small" style={{ paddingLeft: indent }}>
            {b}
          </div>,
        )
        last = b
      }
      out.push(<SessionRow key={s.key} s={s} indent={indent} chat={openChatOf(chatPanels, s.nativeId)} />)
    }
    return out
  }

  if (!sessions.length) return <div className="muted small pad">{t('Сессий нет')}</div>
  if (!groups) return <div className="session-tree">{byDate(sessions, 12)}</div>
  return (
    <div className="session-tree">
      {groups.map(([project, list], i) => {
        const isClosed = closed[project] ?? i >= 4
        return (
          <div key={project || '—'}>
            <div className="project-row" title={project} onClick={() => setClosed((c) => ({ ...c, [project]: !isClosed }))}>
              <i className={`codicon codicon-chevron-${isClosed ? 'right' : 'down'}`} />
              <i className="codicon codicon-folder" />
              <span className="ellipsis">{projectName(project || null)}</span>
              <span className="muted small">{list.length}</span>
            </div>
            {!isClosed && byDate(list, 28)}
          </div>
        )
      })}
    </div>
  )
}

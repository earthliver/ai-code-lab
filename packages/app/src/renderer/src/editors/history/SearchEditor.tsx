import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { TranscriptItem } from '@efpat/shared/agent'
import type { Facet, SearchGroup, SearchHit, SearchResult, SearchScope, Snippet, TranscriptView } from '@efpat/shared/history'
import type { EditorProps } from '../registry'
import { ItemView } from '../chat/Items'
import { historyCall, useHistory } from '../../history/client'
import { openTranscript, sessionMenu, type SearchParams } from '../../history/actions'
import { t, tp } from '@efpat/shared/i18n'
import { fmtNum, KIND_FILTER, KIND_LABEL, modelShort, projectName, shortTime } from '../../history/format'
import { showContextMenu } from '../../workbench/ContextMenu'
import { askText } from '../../workbench/Dialogs'
import { notify } from '../../state/notify'
import { formatKey, isModKey } from '../../commands/keybindings'

const SCOPES: [SearchScope, string][] = [
  ['all', t('Всё')],
  ['prompts', t('Мои запросы')],
  ['answers', t('Ответы')],
  ['tools', t('Инструменты')],
  ['commands', t('Команды')],
  ['plans', t('Планы')],
]

const HELP: [string, string][] = [
  [t('слово'), t('с морфологией и как префикс: «запросы» найдёт «запросом»')],
  [t('"фраза"'), t('точная фраза')],
  [t('пре*  *под*'), t('префикс; подстрока (от 3 символов)')],
  [t('-слово'), t('исключить; работает и с полями: -tool:Bash')],
  ['a OR b  ( )', t('«или»; пробел — «и»')],
  ['/regex/', t('регулярное выражение')],
  // русский синоним поля (в:) показываем только в русском интерфейсе
  [t('in: в:'), 'prompt answer tool result thinking command summary plan subagent title choice'],
  ['tool: cmd:', t('tool:Bash, tool:mcp__jira*; cmd:npm — текст команды')],
  ['model: agent:', t('модель; тип или описание субагента')],
  ['is:', 'error interrupted starred live subagent'],
  ['after: before: date:', '2026-09-01, -7d, -2w, today, week, 2026-09'],
  ['project: file: branch:', t('папка проекта; файл, который правили; ветка git')],
  ['tag: title: source:', t('тег; заголовок; claude / history / plan')],
  ['has:', 'subagents error interrupted plan compaction pr'],
  ['sort:', t('rel (по умолчанию), new, old')],
]

function Highlight({ s }: { s: Snippet }) {
  const parts: ReactNode[] = []
  let pos = 0
  s.ranges.forEach(([a, b], i) => {
    if (a < pos) return
    if (a > pos) parts.push(s.text.slice(pos, a))
    parts.push(<mark key={i}>{s.text.slice(a, b)}</mark>)
    pos = b
  })
  parts.push(s.text.slice(pos))
  return (
    <span className="snippet">
      {s.pre && '…'}
      {parts}
      {s.post && '…'}
    </span>
  )
}

function FacetList({ title, facets, render, onPick }: { title: string; facets: Facet[]; render?: (v: string) => string; onPick: (v: string) => void }) {
  const [all, setAll] = useState(false)
  if (!facets.length) return null
  const list = all ? facets : facets.slice(0, 8)
  return (
    <div className="facet">
      <div className="facet-title">{title}</div>
      {list.map((f) => (
        <div key={f.value} className="facet-row" title={f.value} onClick={() => onPick(f.value)}>
          <span className="ellipsis">{render ? render(f.value) : f.value}</span>
          <span className="facet-count">{fmtNum(f.count)}</span>
        </div>
      ))}
      {facets.length > 8 && (
        <button className="link-inline small" onClick={() => setAll((a) => !a)}>
          {all ? t('свернуть') : t('ещё {n}', { n: facets.length - 8 })}
        </button>
      )}
    </div>
  )
}

/** Окно транскрипта вокруг совпадения — предпросмотр справа. Транскрипты кешируются (последние 6). */
const cache = new Map<string, Promise<TranscriptView>>()
function transcriptOf(key: string, agentId: string): Promise<TranscriptView> {
  const k = `${key}|${agentId}`
  let p = cache.get(k)
  if (!p) {
    p = historyCall<TranscriptView>('transcript', { key, agentId })
    cache.set(k, p)
    if (cache.size > 6) cache.delete(cache.keys().next().value!)
    p.catch(() => cache.delete(k))
  }
  return p
}

function Preview({ group, hit }: { group: SearchGroup; hit: SearchHit }) {
  const [items, setItems] = useState<TranscriptItem[] | null>(null)
  const [focus, setFocus] = useState<string | null>(null)
  useEffect(() => {
    let alive = true
    setItems(null)
    void transcriptOf(group.session.key, hit.agentId).then((v) => {
      if (!alive) return
      const id = v.byUuid[hit.uuid]
      const idx = Math.max(0, id ? v.items.findIndex((i) => i.id === id) : 0)
      setItems(v.items.slice(Math.max(0, idx - 3), idx + 8))
      setFocus(id ?? null)
    })
    return () => {
      alive = false
    }
  }, [group.session.key, hit.uuid, hit.agentId])
  return (
    <div className="search-preview">
      <div className="preview-head">
        <b className="ellipsis">{group.session.title}</b>
        <button className="btn small" onClick={() => openTranscript({ key: group.session.key, agentId: hit.agentId || undefined, focusUuid: hit.uuid, title: group.session.title })}>
          {t('Открыть')}
        </button>
      </div>
      <div className="preview-body">
        {!items && <div className="muted pad">{t('Загрузка…')}</div>}
        {items?.map((it) => (
          <div key={it.id} className={it.id === focus ? 'preview-focus' : undefined}>
            <ItemView item={it} />
          </div>
        ))}
      </div>
    </div>
  )
}

export function SearchEditor({ params, api }: EditorProps<SearchParams>) {
  const [query, setQuery] = useState(params.query ?? '')
  const [scope, setScope] = useState<SearchScope>((params.scope as SearchScope) ?? 'all')
  const [sort, setSort] = useState<'auto' | 'rel' | 'new' | 'old'>('auto')
  const [wholeWords, setWholeWords] = useState(false)
  const [morphology, setMorphology] = useState(true)
  const [limit, setLimit] = useState(50)
  const [res, setRes] = useState<SearchResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [sel, setSel] = useState<{ g: number; h: number } | null>(null)
  const [help, setHelp] = useState(false)
  const [recent, setRecent] = useState<string[]>([])
  const [showRecent, setShowRecent] = useState(false)
  const version = useHistory((s) => s.version)
  const input = useRef<HTMLInputElement>(null)
  const seq = useRef(0)

  useEffect(() => {
    input.current?.focus()
    void historyCall<string[]>('search.recent').then(setRecent)
  }, [])
  // команда «Поиск» с выделенным текстом открывает ту же вкладку с новым запросом
  useEffect(() => {
    if (params.query !== undefined && params.query !== query) setQuery(params.query)
  }, [params.query])

  const run = (remember: boolean) => {
    const q = query.trim()
    const my = ++seq.current
    if (!q) {
      setRes(null)
      return
    }
    setBusy(true)
    void historyCall<SearchResult>('search', {
      query: q,
      scope,
      sort: sort === 'auto' ? undefined : sort,
      wholeWords,
      morphology,
      limit,
      hitsPerSession: 3,
      remember,
    })
      .then((r) => {
        if (my !== seq.current) return
        setRes(r)
        setSel(r.groups.length ? { g: 0, h: 0 } : null)
        api.setTitle(t('Поиск: {q}', { q: q.length > 24 ? `${q.slice(0, 23)}…` : q }))
        api.updateParameters({ ...params, query: q, scope })
      })
      .catch((e: Error) => notify('error', e.message))
      .finally(() => my === seq.current && setBusy(false))
  }

  // поиск по мере ввода (с паузой), Enter — сразу и в историю запросов
  useEffect(() => {
    const timer = setTimeout(() => run(false), 250)
    return () => clearTimeout(timer)
  }, [query, scope, sort, wholeWords, morphology, limit])
  // индекс обновился — повторить тихо
  useEffect(() => {
    if (res) run(false)
  }, [version])

  const addFilter = (f: string) => setQuery((q) => (q.split(/\s+/).includes(f) ? q : `${q.trim()} ${f}`.trim()))
  const quote = (v: string) => (/\s/.test(v) ? `"${v}"` : v)
  const selected = res && sel ? { group: res.groups[sel.g], hit: res.groups[sel.g]?.hits[sel.h] } : null

  const keyNav = (e: React.KeyboardEvent) => {
    if (!res?.groups.length || !sel) return
    const flat = res.groups.flatMap((g, gi) => g.hits.map((_, hi) => ({ g: gi, h: hi })))
    const i = flat.findIndex((x) => x.g === sel.g && x.h === sel.h)
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setSel(flat[Math.min(flat.length - 1, i + 1)]!)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setSel(flat[Math.max(0, i - 1)]!)
    } else if (e.key === 'Enter' && isModKey(e) && selected?.hit && selected.group) {
      openTranscript({ key: selected.group.session.key, agentId: selected.hit.agentId || undefined, focusUuid: selected.hit.uuid })
    }
  }

  return (
    <div className="search-editor" onKeyDown={keyNav}>
      <div className="search-top">
        <div className="search-input-wrap">
          <i className="codicon codicon-search" />
          <input
            ref={input}
            className="input search-input"
            placeholder={t('Поиск по истории: слова, «фразы», *подстроки*, поля in: tool: project: after: …')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onFocus={() => setShowRecent(true)}
            onBlur={() => setTimeout(() => setShowRecent(false), 150)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !isModKey(e)) {
                setShowRecent(false)
                run(true)
              }
            }}
          />
          {busy && <i className="codicon codicon-loading codicon-modifier-spin" />}
          <button className={`icon-btn toggle${wholeWords ? ' on' : ''}`} title={t('Только целые слова')} onClick={() => setWholeWords((v) => !v)}>
            <i className="codicon codicon-whole-word" />
          </button>
          <button className={`icon-btn toggle${morphology ? ' on' : ''}`} title={t('Морфология: формы слова (запросы → запросом)')} onClick={() => setMorphology((v) => !v)}>
            <i className="codicon codicon-symbol-text" />
          </button>
          <select className="select small" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} title={t('Порядок')}>
            <option value="auto">{t('По релевантности')}</option>
            <option value="new">{t('Сначала новые')}</option>
            <option value="old">{t('Сначала старые')}</option>
          </select>
          <button
            className="icon-btn"
            title={t('Сохранить поиск')}
            disabled={!query.trim()}
            onClick={async () => {
              const name = await askText(t('Сохранить поиск'), t('Название:'), query.trim().slice(0, 40))
              if (name) {
                await historyCall('saved.add', { name, query: query.trim(), scope })
                useHistory.setState((s) => ({ version: s.version + 1 }))
              }
            }}
          >
            <i className="codicon codicon-save" />
          </button>
          <button className={`icon-btn toggle${help ? ' on' : ''}`} title={t('Синтаксис запроса')} onClick={() => setHelp((h) => !h)}>
            <i className="codicon codicon-question" />
          </button>
          {showRecent && !query && recent.length > 0 && (
            <div className="recent-menu">
              {recent.slice(0, 12).map((r) => (
                <div key={r} className="slash-row" onMouseDown={() => setQuery(r)}>
                  <i className="codicon codicon-history" /> {r}
                </div>
              ))}
            </div>
          )}
        </div>
        {help && (
          <div className="search-help small">
            {HELP.map(([a, b]) => (
              <Fragment key={a}>
                <code>{a}</code>
                <span className="muted">{b}</span>
              </Fragment>
            ))}
          </div>
        )}
        <div className="search-scopes">
          {SCOPES.map(([id, label]) => (
            <button key={id} className={`scope-chip${scope === id ? ' on' : ''}`} onClick={() => setScope(id)}>
              {label}
            </button>
          ))}
          <div className="spacer" />
          {res && (
            <span className="muted small">
              {res.total
                ? t('{matches} в {sessions}', {
                    matches: tp(res.total, '{n} совпадение|{n} совпадения|{n} совпадений', { n: fmtNum(res.total) }),
                    sessions: tp(res.sessions, '{n} сессии|{n} сессиях|{n} сессиях', { n: fmtNum(res.sessions) }),
                  })
                : t('Ничего не найдено')}
              {` · ${t('{n} мс', { n: Math.round(res.ms) })}`}
            </span>
          )}
        </div>
        {res?.errors.length ? <div className="chat-notice warning small">{res.errors.join(' · ')}</div> : null}
      </div>

      <div className="search-main">
        <div className="search-facets">
          {res && (
            <>
              {res.capped && <div className="muted small pad">{t('Фасеты по первым 5000 совпадениям')}</div>}
              <FacetList title={t('Вид сообщения')} facets={res.facets.kind} render={(v) => KIND_LABEL[v] ?? v} onPick={(v) => KIND_FILTER[v] && addFilter(KIND_FILTER[v]!)} />
              <FacetList title={t('Проект')} facets={res.facets.project} render={projectName} onPick={(v) => addFilter(`project:${quote(projectName(v))}`)} />
              <FacetList title={t('Месяц')} facets={res.facets.month} onPick={(v) => addFilter(`date:${v}`)} />
              <FacetList title={t('Модель')} facets={res.facets.model} render={modelShort} onPick={(v) => addFilter(`model:${modelShort(v)}`)} />
              <FacetList title={t('Инструмент')} facets={res.facets.tool} onPick={(v) => addFilter(`tool:${v}`)} />
            </>
          )}
        </div>

        <div className="search-results">
          {!res && !busy && (
            <div className="search-empty muted">
              <i className="codicon codicon-search" />
              <p>{t('Поиск по всем сессиям Claude Code: запросы, ответы, команды, правки файлов, планы.')}</p>
              <p className="small">
                {t('Например:')} <code>{t('отчёт загрузка after:-30d')}</code>, <code>in:prompt project:pulse</code>, <code>cmd:"git push"</code>, <code>*Board*</code>
              </p>
            </div>
          )}
          {res?.groups.map((g, gi) => (
            <div key={g.session.key} className="result-group">
              <div
                className="result-session"
                onClick={() => openTranscript({ key: g.session.key, title: g.session.title }, { preview: true })}
                onContextMenu={(e) => showContextMenu(e, sessionMenu(g.session))}
                title={g.session.cwd ?? ''}
              >
                {g.session.starred && <i className="codicon codicon-star-full starred" />}
                <i className={`codicon codicon-${g.session.source === 'plan' ? 'list-ordered' : g.session.historyOnly ? 'history' : 'comment-discussion'}`} />
                <span className="result-title ellipsis">{g.session.title}</span>
                <span className="muted small ellipsis">{projectName(g.session.project)}</span>
                <span className="muted small">{shortTime(g.session.updatedAt)}</span>
                <span className="badge">{fmtNum(g.matches)}</span>
              </div>
              {g.hits.map((h, hi) => (
                <div
                  key={h.id}
                  className={`result-hit${sel?.g === gi && sel?.h === hi ? ' active' : ''}`}
                  onClick={() => setSel({ g: gi, h: hi })}
                  onDoubleClick={() => openTranscript({ key: g.session.key, agentId: h.agentId || undefined, focusUuid: h.uuid, title: g.session.title })}
                >
                  <span className={`kind-badge k-${h.kind}`}>{h.tool && (h.kind === 'tool_call' || h.kind === 'tool_result') ? h.tool : (KIND_LABEL[h.kind] ?? h.kind)}</span>
                  {h.agentId && <i className="codicon codicon-hubot muted" title={t('Субагент')} />}
                  <Highlight s={h.snippet} />
                  <span className="muted small hit-time">{shortTime(h.ts)}</span>
                </div>
              ))}
              {g.matches > g.hits.length && (
                <div className="result-more muted small" onClick={() => openTranscript({ key: g.session.key, title: g.session.title, focusUuid: g.hits[0]?.uuid })}>
                  {t('ещё {n} в этой сессии', { n: fmtNum(g.matches - g.hits.length) })}
                </div>
              )}
            </div>
          ))}
          {res && res.groups.length >= limit && res.sessions > res.groups.length && (
            <button className="btn" style={{ margin: 12 }} onClick={() => setLimit((l) => l + 50)}>
              {t('Показать ещё сессии')}
            </button>
          )}
        </div>

        <div className="search-side">{selected?.group && selected.hit ? <Preview group={selected.group} hit={selected.hit} /> : <div className="muted pad small">{t('Выберите совпадение — здесь будет разговор вокруг него. Двойной щелчок или {key} открывает транскрипт.', { key: formatKey('mod+enter') })}</div>}</div>
      </div>
    </div>
  )
}

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { SKILL_SOURCES, type SkillInfo, type SkillSource } from '@efpat/shared/agentkit'
import { locale, t } from '@efpat/shared/i18n'
import { invoke } from '../ipc'
import { notify } from '../state/notify'
import { openEditor, type EditorProps } from '../editors/registry'
import { useSkills } from './store'
import { isModKey } from '../commands/keybindings'
import { isMac } from '../platform'

export interface SkillsParams {
  query?: string
  filter?: string
}

const SOURCES = Object.keys(SKILL_SOURCES) as SkillSource[]

function highlight(text: string, q: string): ReactNode {
  if (!q) return text
  const low = text.toLowerCase()
  const out: ReactNode[] = []
  let i = 0
  for (;;) {
    const j = low.indexOf(q, i)
    if (j < 0) break
    out.push(text.slice(i, j), <mark key={j}>{text.slice(j, j + q.length)}</mark>)
    i = j + q.length
  }
  out.push(text.slice(i))
  return out
}

function fmtTime(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(locale(), { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export function openSkillFile(file: string): void {
  openEditor('file', { path: file, mode: 'source' })
}

function SkillCard({ s, q }: { s: SkillInfo; q: string }) {
  const copy = () => {
    void navigator.clipboard.writeText('/' + s.name)
    notify('info', t('Скопировано: /{name}', { name: s.name }))
  }
  return (
    <div className={`skill-card${s.problems.length ? ' bad' : ''}`} id={`skill-${s.name}`}>
      <div className="head">
        <span className="name">{highlight(s.name, q)}</span>
        {s.origin && <span className="skill-badge soft" title={t('Автор скила')}>{s.origin}</span>}
        {s.manualOnly && (
          <span className="skill-badge" title={t('disable-model-invocation: true — Claude сам его не вызывает, только командой /{name}', { name: s.name })}>
            {t('только вручную')}
          </span>
        )}
        {s.modelOnly && (
          <span className="skill-badge" title={t('user-invocable: false — в меню / его нет, вызывает только Claude')}>
            {t('только для Claude')}
          </span>
        )}
        {s.problems.length > 0 && <span className="skill-badge warn">{t('проблема')}</span>}
        {s.inSession === false && !s.manualOnly && (
          <span className="skill-badge soft" title={t('В журнале последней сессии этой папки скила нет')}>
            {t('нет в сессии')}
          </span>
        )}
        <span className="actions">
          <button className="link-inline" title={t('Скопировать /{name}', { name: s.name })} onClick={copy}>
            {t('копировать')}
          </button>
          {s.file && (
            <>
              <button className="link-inline" title={s.file} onClick={() => openSkillFile(s.file!)}>
                SKILL.md
              </button>
              <button className="link-inline" title={isMac() ? t('Показать в Finder') : t('Показать в проводнике')} onClick={() => void invoke('shell.showItemInFolder', { path: s.file! })}>
                {t('папка')}
              </button>
            </>
          )}
        </span>
      </div>
      {s.description ? <p className="desc">{highlight(s.description, q)}</p> : <p className="desc muted">{t('Описания нет')}</p>}
      {s.problems.length > 0 && (
        <div className="skill-box warn">
          {s.problems.map((p) => (
            <div key={p}>{p}</div>
          ))}
        </div>
      )}
      {s.seenDescription !== null && (
        <div className="skill-box warn">
          <b>{s.seenGuessed ? t('Claude, скорее всего, видит:') : t('Claude видит:')}</b> <span className="seen">{s.seenDescription || t('(пусто)')}</span>
        </div>
      )}
      {s.notes.length > 0 && (
        <div className="skill-box note">
          {s.notes.map((p) => (
            <div key={p}>{p}</div>
          ))}
        </div>
      )}
    </div>
  )
}

/** Вкладка «Скилы»: полный каталог с описаниями, поиском и фильтрами (как панель расширения). */
export function SkillsEditor({ params, api }: EditorProps<SkillsParams>) {
  const { snap, error, refresh } = useSkills()
  const [query, setQuery] = useState(params.query ?? '')
  const [filter, setFilter] = useState(params.filter ?? 'all')
  const [compact, setCompact] = useState(false)
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!snap) void refresh()
  }, [snap, refresh])
  // новый запрос из боковой панели — в ту же вкладку
  useEffect(() => {
    if (params.query !== undefined) setQuery(params.query)
    if (params.filter !== undefined) setFilter(params.filter)
  }, [params.query, params.filter])

  const q = query.trim().toLowerCase()
  const matches = (s: SkillInfo) => {
    if (filter === 'problems' && !s.problems.length) return false
    if (filter !== 'all' && filter !== 'problems' && s.source !== filter) return false
    return !q || s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q)
  }

  if (!snap) return <div className="editor-message muted">{error ?? t('Загрузка скилов…')}</div>
  const c = snap.counts
  const chips: [string, string, number][] = [['all', t('Все'), c.count]]
  for (const k of SOURCES) if (c[k]) chips.push([k, SKILL_SOURCES[k].title, c[k]])
  if (c.problems) chips.push(['problems', t('С проблемами'), c.problems])
  const shown = snap.skills.filter(matches)

  return (
    <div
      className={`skills-editor${compact ? ' compact' : ''}`}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (isModKey(e) && e.code === 'KeyF') {
          e.preventDefault()
          input.current?.select()
        }
      }}
    >
      <div className="skills-inner">
        <div className="skills-top">
          <div className="transcript-title-row">
            <h1>
              {t('Скилы Claude Code')} <span className="muted">— {c.count}</span>
            </h1>
            <div className="spacer" />
            <button className="btn secondary" onClick={() => setCompact((v) => !v)}>
              {compact ? t('Полностью') : t('Кратко')}
            </button>
            <button className="icon-btn" title={t('Обновить')} onClick={() => void refresh()}>
              <i className="codicon codicon-refresh" />
            </button>
          </div>
          <div className="muted small">
            {snap.session
              ? (snap.builtinIncluded
                  ? t('Встроенные — по журналу сессии от {time}', { time: fmtTime(snap.session.at) })
                  : t('Встроенные (скрыты настройкой) — по журналу сессии от {time}', { time: fmtTime(snap.session.at) })) +
                (snap.session.version ? `, Claude Code ${snap.session.version}` : '')
              : t('Журнала сессии для этой папки нет — встроенные скилы и плагины не показаны')}
            {' · '}
            {t('личные скилы: {path}', { path: snap.userRoot })}
          </div>
          <input
            ref={input}
            className="input"
            type="search"
            placeholder={t('Поиск по имени и описанию')}
            value={query}
            autoFocus
            onChange={(e) => {
              setQuery(e.target.value)
              api.updateParameters({ ...params, query: e.target.value })
            }}
          />
          <div className="skills-chips">
            {chips.map(([k, title, n]) => (
              <button key={k} className={`chip-btn${filter === k ? ' on' : ''}`} onClick={() => setFilter(k)}>
                {title}
                <span className="n">{n}</span>
              </button>
            ))}
          </div>
        </div>
        {shown.length === 0 && <p className="muted pad">{snap.skills.length ? t('Ничего не нашлось') : t('Скилов не найдено')}</p>}
        {SOURCES.map((k) => {
          const group = shown.filter((s) => s.source === k)
          if (!group.length) return null
          return (
            <section key={k} className="skills-section">
              <h2>
                {SKILL_SOURCES[k].title} <span className="muted">{group.length}</span>
              </h2>
              <p className="muted small">{SKILL_SOURCES[k].hint}</p>
              {group.map((s) => (
                <SkillCard key={s.name} s={s} q={q} />
              ))}
            </section>
          )
        })}
      </div>
    </div>
  )
}

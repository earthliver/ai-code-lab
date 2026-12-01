import { useEffect, useState } from 'react'
import { SKILL_SOURCES, type SkillSource } from '@efpat/shared/agentkit'
import { t } from '@efpat/shared/i18n'
import { openEditor } from '../editors/registry'
import { useSkills } from './store'
import { openSkillFile, type SkillsParams } from './SkillsEditor'

export function openSkillsCatalog(p: SkillsParams = {}): void {
  const panel = openEditor('skills', p)
  // вкладка каталога одна: если уже открыта, новый запрос или фильтр — в неё
  const cur = panel?.params as (SkillsParams & Record<string, unknown>) | undefined
  if (panel && cur && (p.query !== undefined || p.filter !== undefined)) panel.api.updateParameters({ ...cur, query: p.query ?? '', filter: p.filter ?? 'all' })
}

/** Боковая панель «Скилы»: короткий список по источникам; полный каталог — во вкладке. */
export function SkillsView() {
  const { snap, error, refresh } = useSkills()
  const [filter, setFilter] = useState('')
  useEffect(() => {
    if (!snap) void refresh()
  }, [snap, refresh])

  const q = filter.trim().toLowerCase()
  const list = (snap?.skills ?? []).filter((s) => !q || s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q))
  return (
    <div className="view skills-view">
      <div className="view-actions">
        <div className="filter-box">
          <i className="codicon codicon-filter" />
          <input className="input" placeholder={t('Фильтр скилов')} value={filter} onChange={(e) => setFilter(e.target.value)} />
        </div>
        <button className="icon-btn" title={t('Каталог скилов')} onClick={() => openSkillsCatalog({ query: filter })}>
          <i className="codicon codicon-library" />
        </button>
        <button className="icon-btn" title={t('Обновить')} onClick={() => void refresh()}>
          <i className="codicon codicon-refresh" />
        </button>
      </div>
      {error && <div className="muted small pad">{error}</div>}
      {snap && snap.counts.problems > 0 && (
        <div className="list-row" onClick={() => openSkillsCatalog({ filter: 'problems' })}>
          <i className="codicon codicon-warning" style={{ color: 'var(--c-warning)' }} />
          <span>{t('С проблемами во frontmatter: {n}', { n: snap.counts.problems })}</span>
        </div>
      )}
      <div className="scroll-y" style={{ flex: 1 }}>
        {(Object.keys(SKILL_SOURCES) as SkillSource[]).map((k) => {
          const group = list.filter((s) => s.source === k)
          if (!group.length) return null
          return (
            <div key={k}>
              <div className="skill-group" title={SKILL_SOURCES[k].hint}>
                {SKILL_SOURCES[k].title} · {group.length}
              </div>
              <ul className="list">
                {group.map((s) => (
                  <li
                    key={s.name}
                    className={`list-row two-line skill-row${s.problems.length ? ' bad' : ''}`}
                    title={[s.description, ...s.problems].filter(Boolean).join('\n\n')}
                    onClick={() => (s.file ? openSkillFile(s.file) : openSkillsCatalog({ query: s.name }))}
                  >
                    <i className={`codicon codicon-${s.problems.length ? 'warning' : s.manualOnly ? 'person' : 'book'}`} />
                    <div className="ellipsis">
                      <div className="ellipsis">{s.name}</div>
                      <div className="muted small ellipsis">{s.description || t('Описания нет')}</div>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          )
        })}
      </div>
    </div>
  )
}

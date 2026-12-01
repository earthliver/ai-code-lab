import { useEffect, useMemo, useRef, useState, type ReactElement } from 'react'
import { Fzf, type FzfResultItem } from 'fzf'
import { locale, t } from '@efpat/shared/i18n'
import { providerFor, useQuickInput, type QuickItem } from './quickStore'

interface Row {
  item: QuickItem
  positions?: Set<number>
}

function Highlighted({ text, positions }: { text: string; positions?: Set<number> }) {
  if (!positions?.size) return <>{text}</>
  const out: ReactElement[] = []
  let buf = ''
  let hl = false
  const flush = (key: number) => {
    if (!buf) return
    out.push(hl ? <mark key={key}>{buf}</mark> : <span key={key}>{buf}</span>)
    buf = ''
  }
  for (let i = 0; i < text.length; i++) {
    const h = positions.has(i)
    if (h !== hl) {
      flush(i)
      hl = h
    }
    buf += text[i]
  }
  flush(text.length)
  return <>{out}</>
}

/** Сколько строк рисовать без запроса: весь список файлов профиля (десятки тысяч строк) вешал окно на секунды. */
const MAX_ROWS = 500

export function QuickInput() {
  const { open, value, pick, hide, setValue } = useQuickInput()
  const [items, setItems] = useState<QuickItem[]>([])
  const [loading, setLoading] = useState(false)
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const { provider, query } = pick ? { provider: undefined, query: value } : providerFor(value)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    const source = pick ? pick.items : provider ? provider.items(query) : []
    if (Array.isArray(source)) {
      setItems(source)
      setLoading(false)
      return
    }
    // у разового выбора список ещё собирается — показываем «Загрузка…», а не прежние строки
    if (pick) setItems([])
    setLoading(true)
    void source
      .catch(() => [] as QuickItem[])
      .then((res) => {
        if (cancelled) return
        setItems(res)
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, pick, provider, query])

  const rows: Row[] = useMemo(() => {
    if (!query || provider?.ownFilter) return items.slice(0, MAX_ROWS).map((item) => ({ item }))
    const fzf = new Fzf(items, { selector: (i) => i.filterText ?? i.label, casing: 'case-insensitive', limit: 200 })
    return fzf.find(query).map((r: FzfResultItem<QuickItem>) => ({ item: r.item, positions: r.item.filterText ? undefined : r.positions }))
  }, [items, query, provider])
  const hidden = !query && !provider?.ownFilter ? items.length - rows.length : 0

  useEffect(() => {
    if (!open) return
    const idx = pick?.activeId ? rows.findIndex((r) => r.item.id === pick.activeId) : 0
    setActive(Math.max(0, idx))
  }, [rows, open, pick])

  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 0)
  }, [open])

  useEffect(() => {
    listRef.current?.querySelector('.qi-row.active')?.scrollIntoView({ block: 'nearest' })
  }, [active])

  if (!open) return null

  const accept = (row: Row | undefined) => {
    if (!row) return
    hide()
    setTimeout(() => row.item.run(), 0)
  }

  return (
    <div className="qi-backdrop" onMouseDown={hide}>
      <div className="quick-input" onMouseDown={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          className="input qi-input"
          value={value}
          placeholder={pick?.placeholder ?? provider?.placeholder ?? ''}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') hide()
            else if (e.key === 'ArrowDown') {
              e.preventDefault()
              setActive((a) => Math.min(rows.length - 1, a + 1))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setActive((a) => Math.max(0, a - 1))
            } else if (e.key === 'PageDown') setActive((a) => Math.min(rows.length - 1, a + 10))
            else if (e.key === 'PageUp') setActive((a) => Math.max(0, a - 10))
            else if (e.key === 'Enter') accept(rows[active])
          }}
        />
        <div className="qi-list" ref={listRef}>
          {rows.length === 0 && (
            <div className="qi-empty muted">
              {loading ? (
                <>
                  <i className="codicon codicon-loading codicon-modifier-spin" /> {t('Загрузка…')}
                </>
              ) : (
                t('Ничего не найдено')
              )}
            </div>
          )}
          {rows.map((r, i) => {
            const showGroup = r.item.group && (i === 0 || rows[i - 1]!.item.group !== r.item.group)
            return (
              <div key={r.item.id}>
                {showGroup && <div className="qi-group">{r.item.group}</div>}
                <div className={`qi-row${i === active ? ' active' : ''}`} onMouseEnter={() => setActive(i)} onClick={() => accept(r)}>
                  {r.item.icon && <i className={`codicon codicon-${r.item.icon}`} />}
                  <span className="qi-label">
                    <Highlighted text={r.item.label} positions={r.positions} />
                  </span>
                  {r.item.description && <span className="qi-desc muted">{r.item.description}</span>}
                  {r.item.keybinding && <kbd className="qi-kb">{r.item.keybinding}</kbd>}
                </div>
              </div>
            )
          })}
          {hidden > 0 && <div className="qi-empty muted small">{t('Ещё {count} — начните вводить имя', { count: hidden.toLocaleString(locale()) })}</div>}
        </div>
      </div>
    </div>
  )
}

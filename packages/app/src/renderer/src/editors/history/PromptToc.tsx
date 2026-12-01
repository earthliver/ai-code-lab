import { useState } from 'react'
import { t } from '@efpat/shared/i18n'
import { shortTime } from '../../history/format'

export interface TocPrompt {
  id: string
  text: string
  ts?: number | null
}

const KEY = 'efpat.promptToc.open'

// По умолчанию оглавление свёрнуто (просьба пользователя 25.11.2026: лента важнее, оглавление раскрывают по делу).
// Раскрыли или свернули — следующие транскрипты и чаты открываются так же, и после перезапуска тоже.
function savedOpen(): boolean {
  try {
    return localStorage.getItem(KEY) === '1'
  } catch {
    return false
  }
}
let tocOpen = savedOpen()

/**
 * Оглавление запросов слева от ленты — у транскриптов и у чатов одинаковое: список с временем или, свёрнутое,
 * полоса во всю высоту со стрелкой и подписью (не значок поверх текста). Меньше двух запросов — не показывается.
 */
export function PromptToc({ prompts, onJump }: { prompts: TocPrompt[]; onJump: (index: number) => void }) {
  const [open, setOpenState] = useState(tocOpen)
  const setOpen = (v: boolean) => {
    tocOpen = v
    try {
      localStorage.setItem(KEY, v ? '1' : '0')
    } catch {
      // хранилище окна недоступно — выбор действует до перезапуска
    }
    setOpenState(v)
  }
  if (prompts.length < 2) return null
  if (!open)
    return (
      <button className="toc-rail" title={t('Показать оглавление')} onClick={() => setOpen(true)}>
        <i className="codicon codicon-chevron-right" />
        <span className="toc-rail-label">{t('Запросы · {n}', { n: prompts.length })}</span>
      </button>
    )
  return (
    <div className="transcript-toc">
      <div className="toc-head muted small">
        {t('Запросы · {n}', { n: prompts.length })}
        <button className="icon-btn" title={t('Скрыть оглавление')} onClick={() => setOpen(false)}>
          <i className="codicon codicon-chevron-left" />
        </button>
      </div>
      {prompts.map((p, i) => (
        <div key={p.id} className="toc-row" title={p.text.slice(0, 400)} onClick={() => onJump(i)}>
          <span className="toc-time muted">{shortTime(p.ts ?? null)}</span>
          <span className="ellipsis">{p.text.replace(/\s+/g, ' ').slice(0, 120)}</span>
        </div>
      ))}
    </div>
  )
}

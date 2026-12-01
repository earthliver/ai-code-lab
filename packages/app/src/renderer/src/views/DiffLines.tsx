import { t, tp } from '@efpat/shared/i18n'
import type { DiffLine } from '../chat/diff'

/**
 * Строки диффа с номерами (правки агента в чате, файлы запроса на слияние). onComment — кнопка «комментарий к строке»
 * при наведении (запрос на слияние с правом записи).
 */
export function DiffView({ lines, max = 400, onComment }: { lines: DiffLine[]; max?: number; onComment?: (l: DiffLine) => void }) {
  const shown = lines.slice(0, max)
  return (
    <div className="diff-view">
      {shown.map((l, i) => (
        <div key={i} className={`diff-line ${l.kind}${onComment ? ' commentable' : ''}`}>
          {onComment && l.kind !== 'gap' && (
            <button className="diff-comment" title={t('Комментарий к этой строке…')} aria-label={t('Комментарий к этой строке…')} onClick={() => onComment(l)}>
              <i className="codicon codicon-comment" />
            </button>
          )}
          <span className="diff-no">{l.kind === 'add' ? '' : (l.oldNo ?? '')}</span>
          <span className="diff-no">{l.kind === 'del' ? '' : (l.newNo ?? '')}</span>
          <span className="diff-sign">{l.kind === 'add' ? '+' : l.kind === 'del' ? '−' : ''}</span>
          <span className="diff-text">{l.text || ' '}</span>
        </div>
      ))}
      {lines.length > max && <div className="muted small pad">{tp(lines.length - max, '…ещё {n} строка|…ещё {n} строки|…ещё {n} строк')}</div>}
    </div>
  )
}

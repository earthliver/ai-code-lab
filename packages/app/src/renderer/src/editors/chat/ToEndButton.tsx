// Плавающая кнопка «к концу ленты»: полупрозрачная стрелка вниз над полем ввода, видна, пока ленту
// пролистали вверх. Общая для чата и транскрипта: кладётся в контейнер ленты с position: relative.
import { t } from '@efpat/shared/i18n'

export function ToEndButton({ show, onClick }: { show: boolean; onClick: () => void }) {
  if (!show) return null
  return (
    <button className="feed-to-end" title={t('К концу ленты')} aria-label={t('К концу ленты')} onClick={onClick}>
      <i className="codicon codicon-arrow-down" aria-hidden="true" />
    </button>
  )
}

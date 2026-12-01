import { t } from '@efpat/shared/i18n'
import type { ChatAttention } from './attention'

/**
 * Значок чата на вкладке и в «Открытых чатах»: «!» — агент ждёт ответа (жёлтый) или ход кончился ошибкой (красный);
 * зелёная точка — агент ответил, а вкладку с тех пор не открывали.
 */
export function AttnBadge({ kind, className }: { kind: ChatAttention['kind']; className?: string }) {
  const cls = `attn-badge ${kind}${className ? ` ${className}` : ''}`
  if (kind === 'done') return <span className={cls} role="img" aria-label={t('Агент ответил — вы ещё не смотрели')} />
  return (
    <span className={cls} role="img" aria-label={t('Требуется ваше внимание')}>
      !
    </span>
  )
}

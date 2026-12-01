import { locale, t } from '@efpat/shared/i18n'
import { currentLimits } from '../engine/client'
import { notify } from '../state/notify'
import { showAnchoredMenu, type MenuEntry } from '../workbench/ContextMenu'
import { askText } from '../workbench/Dialogs'
import { limitResetAt, parseClock, tomorrowAt } from './scheduleRule'

const MIN = 60_000

/** Время отправки для показа: сегодня — часы и минуты, иначе ещё и день. */
export function sendTime(at: number): string {
  const d = new Date(at)
  const today = new Date().toDateString() === d.toDateString()
  return d.toLocaleString(locale(), today ? { hour: '2-digit', minute: '2-digit' } : { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}

/** Когда лимит подписки снова пустит (с минутой запаса); null — лимиты не известны. */
export function limitReset(): number | null {
  return limitResetAt(currentLimits(), Date.now())
}

/**
 * «Отправить позже»: меню под кнопкой-часами. subscription — чат на подписке основного входа: есть пункт «после
 * сброса лимита». onPick получает время отправки.
 */
export function showScheduleMenu(anchor: HTMLElement, subscription: boolean, onPick: (at: number) => void): void {
  const now = Date.now()
  const items: MenuEntry[] = []
  if (subscription) {
    const reset = limitReset()
    items.push(
      reset
        ? { label: t('После сброса лимита — {time}', { time: sendTime(reset) }), icon: 'history', run: () => onPick(reset) }
        : { label: t('После сброса лимита — лимиты ещё не известны'), icon: 'history', disabled: true },
      { separator: true },
    )
  }
  items.push(
    { label: t('Через 30 минут'), icon: 'clock', run: () => onPick(now + 30 * MIN) },
    { label: t('Через 1 час'), icon: 'clock', run: () => onPick(now + 60 * MIN) },
    { label: t('Через 3 часа'), icon: 'clock', run: () => onPick(now + 180 * MIN) },
    { label: t('Завтра в 9:00'), icon: 'calendar', run: () => onPick(tomorrowAt(9, now)) },
    { separator: true },
    {
      label: t('В указанное время…'),
      icon: 'watch',
      run: () =>
        void askText(t('Отправить позже'), t('Во сколько отправить? Например, 18:30 — сегодня, а если это время прошло, то завтра.'), '', t('ЧЧ:ММ')).then((v) => {
          if (v === null) return
          const when = parseClock(v, Date.now())
          if (when) onPick(when)
          else notify('warning', t('Не понял время «{value}» — нужно ЧЧ:ММ, например 18:30', { value: v.slice(0, 20) }))
        }),
    },
  )
  showAnchoredMenu(anchor, items, { align: 'end' })
}

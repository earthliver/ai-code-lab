import { t } from '@efpat/shared/i18n'

/** «5 мин назад», «вчера 14:20», «12.10 09:05» — коротко для списков. */
export function whenText(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  const mins = Math.round((Date.now() - d.getTime()) / 60_000)
  if (mins < 1) return t('только что')
  if (mins < 60) return t('{n} мин назад', { n: mins })
  const hm = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  const today = new Date()
  if (d.toDateString() === today.toDateString()) return hm
  const y = new Date(today.getTime() - 86_400_000)
  if (d.toDateString() === y.toDateString()) return t('вчера {time}', { time: hm })
  return `${d.toLocaleDateString([], { day: '2-digit', month: '2-digit' })} ${hm}`
}

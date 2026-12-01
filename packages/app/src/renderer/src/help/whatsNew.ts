import { t } from '@efpat/shared/i18n'
import { notify } from '../state/notify'
import { openHelp } from './docs'

const SEEN_KEY = 'efpat.whatsNew.seen'

/**
 * После обновления — одно уведомление «Обновлено до версии …» с кнопкой «Что нового». Версия запоминается в
 * localStorage окна (переживает обновление); при первой установке — молча, приветствие и так открыто.
 */
export function announceUpdate(version: string | undefined): void {
  if (!version) return
  let seen: string | null = null
  try {
    seen = localStorage.getItem(SEEN_KEY)
    localStorage.setItem(SEEN_KEY, version)
  } catch {
    return
  }
  if (!seen || seen === version) return
  notify('info', t('AI Code Lab обновлён до версии {version}.', { version }), [{ label: t('Что нового'), run: () => openHelp('whats-new') }])
}

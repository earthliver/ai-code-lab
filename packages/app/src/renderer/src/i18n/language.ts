import { LANGS, lang, type Lang } from '@efpat/shared/i18n'
import { invoke } from '../ipc'
import { useApp } from '../state/app'
import { confirm } from '../workbench/Dialogs'

/**
 * Смена языка интерфейса: сохранить настройку и предложить перезапуск (main и утилиты знают язык с запуска).
 * Вопрос задаётся уже на выбранном языке — его пользователь точно прочтёт.
 */
export async function changeLanguage(l: Lang): Promise<void> {
  if (l === lang()) return
  await useApp.getState().updateSettings({ ui: { language: l } })
  const en = l === 'en'
  const r = await confirm(
    en ? 'Interface language' : 'Язык интерфейса', // i18n-ignore
    en ? `${LANGS.en} takes effect after a restart. Restart now?` : `${LANGS.ru} — после перезапуска. Перезапустить сейчас?`, // i18n-ignore
    [
      { id: 'now', label: en ? 'Restart now' : 'Перезапустить', primary: true }, // i18n-ignore
      { id: 'later', label: en ? 'Later' : 'Позже' }, // i18n-ignore
    ],
    'later',
  )
  if (r === 'now') await invoke('app.relaunch')
}

// Язык интерфейса для main и утилит — до загрузки модулей со строками: shared/i18n читает EFPAT_LANG при импорте,
// а строки уровня модуля (каталоги, меню) вычисляются сразу. Поэтому этот модуль — первый импорт main/index.ts.
// Настройки важнее окружения: после смены языка app.relaunch() наследует старый EFPAT_LANG.
import { app } from 'electron'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Windows не должен искать исполняемые файлы в рабочей папке дочернего процесса (git в корне репозитория,
// оболочки и т.п.): иначе подложенный git.exe/cmd.exe подменил бы системный. Флаг наследуют утилиты через childEnv.
process.env.NoDefaultCurrentDirectoryInExePath = '1'

/** Язык системы: первый из предпочитаемых языков ОС (отвечает и до ready), иначе локаль ICU. Русский — ru, остальное — en. */
function systemLang(): 'ru' | 'en' {
  let first = ''
  try {
    first = app.getPreferredSystemLanguages()[0] ?? ''
  } catch {
    // нет ответа — ниже локаль ICU
  }
  if (!first) first = Intl.DateTimeFormat().resolvedOptions().locale
  return /^ru(?:[-_]|$)/i.test(first) ? 'ru' : 'en'
}

// язык не выбран — язык системы; проверки (EFPAT_DATA_DIR: e2e, run-debug) — по-русски, чтобы не зависеть от машины
const fallbackLang = (): 'ru' | 'en' => (process.env.EFPAT_DATA_DIR ? 'ru' : systemLang())

try {
  const dir = process.env.EFPAT_DATA_DIR ? join(process.env.EFPAT_DATA_DIR, 'config') : app.getPath('userData')
  const s = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')) as { ui?: { language?: string } }
  const l = s?.ui?.language
  process.env.EFPAT_LANG = l === 'en' || l === 'ru' ? l : fallbackLang()
} catch {
  // настроек ещё нет (первый запуск) — язык системы, если окружение не сказало иначе
  process.env.EFPAT_LANG ??= fallbackLang()
}

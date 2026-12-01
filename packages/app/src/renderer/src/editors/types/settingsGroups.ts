// Группы разделов вкладки «Настройки» и заголовки разделов ядра — для навигации справа (SettingsNav.tsx).
// Раздел модуля (registerSettingsSection) идёт в группу того раздела ядра, за которым он стоит. Файл не зависит от
// остального окна: его читает и тест в Node.
import { t } from '@efpat/shared/i18n'

/** Заголовки разделов ядра; список разделов сверяется с CORE_SECTIONS в settingsSections.ts (ошибка типов при расхождении). */
export const CORE_TITLES = {
  appearance: () => t('Оформление'),
  editor: () => t('Редактор'),
  terminal: () => t('Терминал'),
  files: () => t('Файлы'),
  chat: () => t('Чат'),
  agentPanel: () => t('Панель «Агент»'),
  skills: () => t('Скилы'),
  modules: () => t('Модули'),
  network: () => t('Сеть'),
  vpn: () => 'VPN',
} satisfies Record<string, () => string>

export type CoreSection = keyof typeof CORE_TITLES

export interface SettingsGroupDef {
  id: string
  title: () => string
  sections: readonly CoreSection[]
}

/** Группы — в порядке на вкладке. Каждый раздел ядра входит ровно в одну (тест settingsSearch.test.ts). */
export const SETTINGS_GROUPS: readonly SettingsGroupDef[] = [
  { id: 'ui', title: () => t('Интерфейс'), sections: ['appearance', 'editor', 'terminal', 'files'] },
  { id: 'ai', title: () => t('Чат и агенты'), sections: ['chat', 'agentPanel', 'skills'] },
  { id: 'modules', title: () => t('Модули'), sections: ['modules'] },
  { id: 'net', title: () => t('Сеть и безопасность'), sections: ['network', 'vpn'] },
]

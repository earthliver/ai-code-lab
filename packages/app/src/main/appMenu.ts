/**
 * Меню приложения macOS (решение Василия 24.11.2026: своё меню остаётся в заголовке окна, а в строке меню macOS —
 * короткое системное). Без него Electron ставит своё по умолчанию — с «Reload» и «Toggle DevTools». «Правка» —
 * системные роли: ⌘C/⌘V/⌘Z/⌘A в полях ввода. Клавиши окна (⌘W, ⌘, и др.) обрабатывает само окно и гасит событие,
 * поэтому меню их не перехватывает; пункта «Закрыть окно» с ⌘W здесь нет. В Windows меню приложения нет (как было).
 */
import { app, Menu, type MenuItemConstructorOptions } from 'electron'
import { t } from '@efpat/shared/i18n'

/** команды окна, которые зовёт меню (окно выполняет только их) */
export type MenuCommand = 'app.about' | 'workbench.openSettings'

export function installMacMenu(run: (command: MenuCommand) => void): void {
  if (process.platform !== 'darwin') return
  const name = app.name
  const sep: MenuItemConstructorOptions = { type: 'separator' }
  const template: MenuItemConstructorOptions[] = [
    {
      label: name,
      submenu: [
        { label: t('О программе {name}', { name }), click: () => run('app.about') },
        sep,
        { label: t('Настройки…'), accelerator: 'Cmd+,', click: () => run('workbench.openSettings') },
        sep,
        { role: 'services', label: t('Службы') },
        sep,
        { role: 'hide', label: t('Скрыть {name}', { name }) },
        { role: 'hideOthers', label: t('Скрыть остальные') },
        { role: 'unhide', label: t('Показать все') },
        sep,
        { role: 'quit', label: t('Завершить {name}', { name }) },
      ],
    },
    {
      label: t('Правка'),
      submenu: [
        { role: 'undo', label: t('Отменить') },
        { role: 'redo', label: t('Вернуть') },
        sep,
        { role: 'cut', label: t('Вырезать') },
        { role: 'copy', label: t('Копировать') },
        { role: 'paste', label: t('Вставить') },
        { role: 'selectAll', label: t('Выделить всё') },
      ],
    },
    {
      label: t('Окно'),
      submenu: [
        { role: 'minimize', label: t('Свернуть окно') },
        { role: 'zoom', label: t('Масштабировать окно') },
        sep,
        { role: 'front', label: t('Все окна — вперёд') },
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

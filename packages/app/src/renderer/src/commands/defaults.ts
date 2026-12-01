import type { AppSettings } from '@efpat/shared'
import { LANGS, lang, locale, t, type Lang } from '@efpat/shared/i18n'
import { changeLanguage } from '../i18n/language'
import { invoke } from '../ipc'
import { useApp } from '../state/app'
import { STYLES, type StyleId } from '../theme/themes'
import { useLayout } from '../state/layout'
import { notify } from '../state/notify'
import { closeEditor, closeGroup, getDockApi, getEditorType, isPinned, openEditor, reopenClosed, setPinned, useEditorState, type PanelMeta } from '../editors/registry'
import { registerQuickProvider, useQuickInput, type QuickItem } from '../workbench/quickStore'
import { allCommands, commandLabel, executeCommand, registerCommands, type Command } from './registry'
import { formatKey, keybindingFor } from './keybindings'
import { openHelp } from '../help/docs'
import { isMac } from '../platform'

const user = () => useApp.getState().settings?.keybindings ?? []
const withKey = (id: string) => {
  const k = keybindingFor(id, user())
  return k ? formatKey(k) : undefined
}

function activeGroup() {
  return getDockApi()?.activeGroup
}

function cycleInGroup(delta: number): void {
  const g = activeGroup()
  if (!g || g.panels.length < 2) return
  const i = g.activePanel ? g.panels.indexOf(g.activePanel) : 0
  g.panels[(i + delta + g.panels.length) % g.panels.length]?.api.setActive()
}

async function saveAll(): Promise<void> {
  const st = useEditorState.getState()
  for (const [id, dirty] of Object.entries(st.dirty)) if (dirty) await st.savers[id]?.()
}

export function registerDefaultCommands(): () => void {
  const view = (id: string, title: string): Command => ({
    id: `workbench.view.${id}`,
    title,
    category: t('Вид'),
    run: () => useLayout.getState().showContainer(id),
  })
  const editCmd = (action: 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll', title: string): Command => ({
    id: `edit.${action}`,
    title,
    category: t('Правка'),
    run: () => invoke('window.edit', { action }),
  })

  return registerCommands([
    { id: 'workbench.showCommands', title: t('Показать все команды'), category: t('Вид'), run: () => useQuickInput.getState().show('>') },
    { id: 'workbench.quickOpen', title: t('Перейти к файлу…'), category: t('Перейти'), run: () => useQuickInput.getState().show('') },
    {
      id: 'workbench.toggleSidebar',
      title: t('Показать или скрыть боковую панель'),
      category: t('Вид'),
      run: () => useLayout.setState((s) => ({ sidebarVisible: !s.sidebarVisible })),
    },
    {
      id: 'workbench.toggleSecondarySidebar',
      title: t('Показать или скрыть панель агента'),
      category: t('Вид'),
      run: () => useLayout.setState((s) => ({ secondaryVisible: !s.secondaryVisible })),
    },
    {
      id: 'workbench.togglePanel',
      title: t('Показать или скрыть нижнюю панель'),
      category: t('Вид'),
      run: () => useLayout.setState((s) => ({ panelVisible: !s.panelVisible })),
    },
    view('explorer', t('Проводник')),
    view('chats', t('Чаты и история')),
    // прежняя команда «История» (Ctrl+Shift+H) — та же панель «Чаты»
    { id: 'workbench.view.history', title: t('История Claude Code'), category: t('Вид'), run: () => useLayout.getState().showContainer('chats') },
    view('git', 'Git'),
    view('skills', t('Скилы')),
    { id: 'workbench.openWelcome', title: t('Добро пожаловать'), category: t('Справка'), run: () => openEditor('welcome', {}) },
    { id: 'help.guide', title: t('Руководство'), category: t('Справка'), run: () => openHelp('guide') },
    { id: 'help.whatsNew', title: t('Что нового'), category: t('Справка'), run: () => openHelp('whats-new') },
    { id: 'workbench.openSettings', title: t('Открыть настройки'), category: t('Настройки'), run: () => openEditor('settings', {}) },
    { id: 'workbench.openKeybindings', title: t('Горячие клавиши'), category: t('Настройки'), run: () => openEditor('keybindings', {}) },
    {
      id: 'workbench.pickTheme',
      title: t('Цветовая тема…'),
      category: t('Настройки'),
      run: () => {
        const cur = useApp.getState().settings?.theme
        const set = (theme: AppSettings['theme']) => () => void useApp.getState().updateSettings({ theme })
        useQuickInput.getState().showPick({
          placeholder: t('Выберите цветовую тему'),
          activeId: cur,
          items: [
            { id: 'dark', label: t('Тёмная'), icon: 'color-mode', run: set('dark') },
            { id: 'light', label: t('Светлая'), icon: 'color-mode', run: set('light') },
            { id: 'system', label: t('Как в системе'), icon: 'color-mode', run: set('system') },
          ],
        })
      },
    },
    {
      id: 'workbench.pickLanguage',
      // на обоих языках сразу: команду должен найти и тот, кто не читает текущий язык
      title: 'Язык интерфейса… / Interface language…', // i18n-ignore
      category: t('Настройки'),
      run: () =>
        useQuickInput.getState().showPick({
          placeholder: 'Язык интерфейса / Interface language', // i18n-ignore
          activeId: lang(),
          items: (Object.keys(LANGS) as Lang[]).map((l) => ({ id: l, label: LANGS[l], icon: 'globe', run: () => void changeLanguage(l) })),
        }),
    },
    {
      id: 'workbench.pickStyle',
      title: t('Стиль оформления…'),
      category: t('Настройки'),
      run: () => {
        const cur = useApp.getState().settings?.style
        useQuickInput.getState().showPick({
          placeholder: t('Выберите стиль оформления (светлый или тёмный — командой «Цветовая тема…»)'),
          activeId: cur,
          items: (Object.keys(STYLES) as StyleId[]).map((id) => ({
            id,
            label: STYLES[id].label,
            description: STYLES[id].description,
            icon: 'symbol-color',
            run: () => void useApp.getState().updateSettings({ style: id }),
          })),
        })
      },
    },
    { id: 'window.zoomIn', title: t('Увеличить'), category: t('Вид'), run: () => invoke('window.zoom', { delta: 0.5 }) },
    { id: 'window.zoomOut', title: t('Уменьшить'), category: t('Вид'), run: () => invoke('window.zoom', { delta: -0.5 }) },
    { id: 'window.zoomReset', title: t('Сбросить масштаб'), category: t('Вид'), run: () => invoke('window.zoom', { reset: true }) },
    { id: 'window.reload', title: t('Перезагрузить окно'), category: t('Разработка'), run: () => invoke('window.reload') },
    { id: 'window.toggleDevTools', title: t('Инструменты разработчика'), category: t('Разработка'), run: () => invoke('window.toggleDevTools') },
    editCmd('undo', t('Отменить')),
    // «Вернуть», а не «Повторить»: «Повторить» в интерфейсе — повтор попытки (Retry)
    editCmd('redo', t('Вернуть')),
    editCmd('cut', t('Вырезать')),
    editCmd('copy', t('Копировать')),
    editCmd('paste', t('Вставить')),
    editCmd('selectAll', t('Выделить всё')),

    // --- вкладки ---
    {
      id: 'editor.close',
      title: t('Закрыть вкладку'),
      category: t('Вкладки'),
      when: () => !!getDockApi()?.activePanel,
      run: () => closeEditor(getDockApi()?.activePanel),
    },
    {
      id: 'editor.closeGroup',
      title: t('Закрыть группу'),
      category: t('Вкладки'),
      run: (groupId?: unknown) => {
        const api = getDockApi()
        const g = typeof groupId === 'string' ? api?.groups.find((x) => x.id === groupId) : api?.activeGroup
        return closeGroup(g)
      },
    },
    {
      id: 'editor.closeAll',
      title: t('Закрыть все вкладки'),
      category: t('Вкладки'),
      run: async () => {
        for (const p of (getDockApi()?.panels ?? []).filter((x) => !isPinned(x))) if (!(await closeEditor(p))) return
      },
    },
    {
      id: 'editor.togglePinned',
      title: t('Прикрепить или открепить вкладку'),
      category: t('Вкладки'),
      run: () => {
        const panel = getDockApi()?.activePanel
        if (panel) setPinned(panel, !isPinned(panel))
      },
    },
    { id: 'editor.reopenClosed', title: t('Открыть закрытую вкладку'), category: t('Вкладки'), run: () => reopenClosed() },
    { id: 'editor.nextInGroup', title: t('Следующая вкладка'), category: t('Вкладки'), run: () => cycleInGroup(1) },
    { id: 'editor.previousInGroup', title: t('Предыдущая вкладка'), category: t('Вкладки'), run: () => cycleInGroup(-1) },
    {
      id: 'editor.focusGroup',
      title: t('Перейти к группе редакторов'),
      category: t('Вкладки'),
      run: (index?: unknown) => {
        const g = getDockApi()?.groups[typeof index === 'number' ? index : 0]
        g?.activePanel?.api.setActive()
      },
    },
    {
      id: 'editor.splitRight',
      title: t('Разделить редактор вправо'),
      category: t('Вкладки'),
      when: () => !!getDockApi()?.activePanel,
      run: () => {
        const api = getDockApi()
        const panel = api?.activePanel
        if (!api || !panel) return
        const { __type, __preview: _p, ...rest } = panel.params as PanelMeta & Record<string, unknown>
        api.addPanel({
          id: `${panel.id}#${Date.now()}`,
          component: __type,
          params: { ...rest, __type },
          title: panel.title,
          position: { referenceGroup: panel.group, direction: 'right' },
        })
      },
    },
    {
      id: 'editor.save',
      title: t('Сохранить'),
      category: t('Файл'),
      when: () => {
        const id = getDockApi()?.activePanel?.id
        return !!id && !!useEditorState.getState().savers[id]
      },
      run: () => {
        const id = getDockApi()?.activePanel?.id
        if (id) return useEditorState.getState().savers[id]?.()
      },
    },
    { id: 'editor.saveAll', title: t('Сохранить всё'), category: t('Файл'), run: saveAll },

    // --- рабочая область ---
    {
      id: 'workspace.openFolder',
      title: t('Открыть папку…'),
      category: t('Файл'),
      run: () => invoke('workspace.pickFolders', { add: false }),
    },
    {
      id: 'workspace.addFolder',
      title: t('Добавить папку в рабочую область…'),
      category: t('Файл'),
      run: () => invoke('workspace.pickFolders', { add: true }),
    },
    {
      id: 'workspace.openRecent',
      title: t('Открыть недавнюю рабочую область…'),
      category: t('Файл'),
      run: () => {
        const recent = useApp.getState().recent
        useQuickInput.getState().showPick({
          placeholder: t('Недавние рабочие области'),
          items: recent.map((w) => ({
            id: w.id,
            label: w.name,
            description: w.folders.join('; '),
            icon: 'root-folder',
            run: () => void invoke('workspace.open', { folders: w.folders }),
          })),
        })
      },
    },
    {
      id: 'workspace.close',
      title: t('Закрыть рабочую область'),
      category: t('Файл'),
      when: () => !!useApp.getState().workspace?.folders.length,
      run: () => invoke('workspace.open', { folders: [] }),
    },
    {
      id: 'workspace.openTerminal',
      title: isMac() ? t('Открыть Терминал macOS в папке рабочей области') : t('Открыть Windows Terminal в папке рабочей области'),
      category: t('Терминал'),
      when: () => !!useApp.getState().workspace?.folders.length,
      run: () => {
        const f = useApp.getState().workspace?.folders[0]
        if (f) return invoke('shell.openTerminal', { cwd: f })
      },
    },

    // --- приложение ---
    { id: 'app.quit', title: t('Выход'), category: t('Файл'), run: () => invoke('app.quit') },
    { id: 'app.openLogs', title: t('Открыть папку журналов'), category: t('Справка'), run: () => invoke('app.openLogs') },
    // вкладка, а не диалог: описание, возможности, данные, версии и автор (About.tsx)
    { id: 'app.about', title: t('О программе'), category: t('Справка'), run: () => openEditor('about', {}) },
    // заглушки следующих этапов — чтобы меню и клавиши были на месте
  ])
}

/** Провайдеры палитры: «>» — команды, без префикса — вкладки и рабочие области, «?» — подсказка. */
export function registerDefaultQuickProviders(): void {
  registerQuickProvider({
    prefix: '>',
    title: t('Команды'),
    placeholder: t('Введите название команды'),
    items: () =>
      allCommands()
        .filter((c) => !c.when || c.when())
        .map(
          (c): QuickItem => ({
            id: c.id,
            label: commandLabel(c),
            keybinding: withKey(c.id),
            run: () => void executeCommand(c.id),
          }),
        )
        .sort((a, b) => a.label.localeCompare(b.label, locale())),
  })
  registerQuickProvider({
    prefix: '',
    title: t('Перейти'),
    placeholder: t('Поиск по открытым вкладкам и рабочим областям («>» — команды, «?» — справка)'),
    items: () => {
      const items: QuickItem[] = []
      for (const p of getDockApi()?.panels ?? []) {
        const meta = p.params as PanelMeta
        items.push({
          id: `panel:${p.id}`,
          label: p.title ?? p.id,
          icon: getEditorType(meta.__type)?.icon(meta) ?? 'file',
          group: t('Открытые вкладки'),
          run: () => p.api.setActive(),
        })
      }
      for (const w of useApp.getState().recent) {
        items.push({
          id: `ws:${w.id}`,
          label: w.name,
          description: w.folders[0],
          icon: 'root-folder',
          group: t('Недавние рабочие области'),
          run: () => void invoke('workspace.open', { folders: w.folders }),
        })
      }
      return items
    },
  })
  registerQuickProvider({
    prefix: '?',
    title: t('Справка'),
    placeholder: t('Что можно ввести в эту строку'),
    ownFilter: true,
    items: () => [
      { id: 'h1', label: t('…  перейти к вкладке или рабочей области'), run: () => useQuickInput.getState().show('') },
      { id: 'h2', label: t('>  выполнить команду'), run: () => useQuickInput.getState().show('>') },
      { id: 'h4', label: t('#  поиск по истории запросов'), run: () => useQuickInput.getState().show('#') },
      { id: 'h3', label: t('?  эта справка'), run: () => useQuickInput.getState().show('?') },
    ],
  })
}

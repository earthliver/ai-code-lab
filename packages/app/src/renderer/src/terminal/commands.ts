import { t } from '@efpat/shared/i18n'
import { invoke } from '../ipc'
import { useApp } from '../state/app'
import { getDockApi, openEditor, type PanelMeta } from '../editors/registry'
import { registerCommands } from '../commands/registry'
import type { TerminalParams } from '../editors/terminal/TerminalEditor'
import { termCall } from './client'
import { fsRoot } from '../files/paths'

function defaultCwd(): string {
  const st = useApp.getState()
  return st.workspace?.folders[0] ?? st.info?.paths.home ?? fsRoot()
}

/** Новая вкладка терминала (оболочка — из настроек «Терминал»). */
export function newTerminal(cwd = defaultCwd()): void {
  openEditor('terminal', { termId: crypto.randomUUID(), cwd } satisfies TerminalParams)
}

function activeTerminal(): TerminalParams | undefined {
  const p = getDockApi()?.activePanel?.params as (PanelMeta & TerminalParams) | undefined
  return p?.__type === 'terminal' ? p : undefined
}

export function registerTerminalCommands(): () => void {
  return registerCommands([
    { id: 'terminal.new', title: t('Новый терминал'), category: t('Терминал'), run: () => newTerminal() },
    {
      id: 'terminal.newInFolder',
      title: t('Новый терминал в папке…'),
      category: t('Терминал'),
      run: async () => {
        const dir = await invoke('dialog.pickFolder', { title: t('Папка терминала') })
        if (dir) newTerminal(dir)
      },
    },
    {
      id: 'terminal.kill',
      title: t('Завершить процесс терминала'),
      category: t('Терминал'),
      when: () => !!activeTerminal(),
      run: () => termCall('term.kill', { id: activeTerminal()!.termId }),
    },
  ])
}

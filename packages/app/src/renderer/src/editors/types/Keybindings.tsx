import { Fragment, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react'
import { locale, t } from '@efpat/shared/i18n'
import { allCommands, commandLabel, onCommandsChanged } from '../../commands/registry'
import { effectiveBindings, formatKey } from '../../commands/keybindings'
import { useApp } from '../../state/app'
import type { EditorProps } from '../registry'

/** Переведённая фраза с элементами разметки на месте {имя} (t() без подстановок оставляет {имя} как есть). */
function withNodes(text: string, nodes: Record<string, ReactNode>): ReactNode[] {
  return text.split(/\{(\w+)\}/).map((part, i) => (i % 2 ? <Fragment key={i}>{nodes[part] ?? `{${part}}`}</Fragment> : part))
}

export function KeybindingsEditor(_props: EditorProps<object>) {
  const user = useApp((s) => s.settings?.keybindings ?? [])
  const version = useSyncExternalStore(onCommandsChanged, () => allCommands().length)
  const [q, setQ] = useState('')
  const rows = useMemo(() => {
    const bindings = effectiveBindings(user)
    const ql = q.trim().toLowerCase()
    return allCommands()
      .map((c) => ({ c, keys: bindings.filter((b) => b.command === c.id).map((b) => formatKey(b.key)) }))
      .filter(({ c, keys }) => !ql || commandLabel(c).toLowerCase().includes(ql) || c.id.includes(ql) || keys.join(' ').toLowerCase().includes(ql))
      .sort((a, b) => commandLabel(a.c).localeCompare(commandLabel(b.c), locale()))
  }, [user, q, version])
  return (
    <div className="keybindings-editor">
      <div className="kb-toolbar">
        <input className="input" style={{ width: '100%' }} placeholder={t('Поиск по командам и клавишам')} value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
        <p className="muted small">
          {withNodes(t('Свои сочетания — в настройках, раздел {section}: {example}; команда с минусом ({minus}) убирает стандартное сочетание.'), {
            section: <code>keybindings</code>,
            example: <code>{'{"key": "ctrl+alt+p", "command": "workbench.quickOpen"}'}</code>,
            minus: <code>-workbench.quickOpen</code>,
          })}
        </p>
      </div>
      <div className="scroll-y kb-table">
        <table>
          <thead>
            <tr>
              <th>{t('Команда')}</th>
              <th>{t('Сочетание')}</th>
              <th>{t('Идентификатор')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ c, keys }) => (
              <tr key={c.id}>
                <td>{commandLabel(c)}</td>
                <td>{keys.map((k) => <kbd key={k}>{k}</kbd>)}</td>
                <td className="muted small">{c.id}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

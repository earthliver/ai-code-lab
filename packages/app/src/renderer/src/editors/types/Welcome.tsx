import { t } from '@efpat/shared/i18n'
import { invoke } from '../../ipc'
import { useApp } from '../../state/app'
import { executeCommand } from '../../commands/registry'
import { formatKey, keybindingFor } from '../../commands/keybindings'
import type { EditorProps } from '../registry'
// логотип с надписью, без подложки (scripts/make-icon.mjs из assets/brand/logo.png): для тёмной темы — со светлой надписью
import logoLight from '../../assets/logo-light.png'
import logoDark from '../../assets/logo-dark.png'

export function WelcomeEditor(_props: EditorProps<object>) {
  const recent = useApp((s) => s.recent)
  const themeKind = useApp((s) => s.themeKind)
  const user = useApp((s) => s.settings?.keybindings ?? [])
  const start: [string, string, string][] = [
    ['comment-discussion', t('Новый чат с агентом'), 'chat.new'],
    ['folder-opened', t('Открыть папку…'), 'workspace.openFolder'],
    ['repo-clone', t('Клонировать репозиторий…'), 'git.clone'],
    ['remote-explorer', t('Открыть проект на сервере…'), 'forge.openProject'],
    ['search', t('Поиск по истории запросов'), 'search.open'],
    ['book', t('Руководство'), 'help.guide'],
    ['sparkle', t('Что нового'), 'help.whatsNew'],
    ['settings-gear', t('Настройки'), 'workbench.openSettings'],
    ['keyboard', t('Горячие клавиши'), 'workbench.openKeybindings'],
  ]
  return (
    <div className="welcome scroll-y">
      <div className="welcome-inner">
        <header className="welcome-head">
          <img className="welcome-logo" src={themeKind === 'dark' ? logoDark : logoLight} alt="AI Code Lab" />
          <p className="muted">{t('Рабочее место для работы с ИИ: чаты агентов, файлы, Git и вся история Claude Code')}</p>
        </header>
        <div className="welcome-cols">
          <section>
            <h2>{t('Начать')}</h2>
            <ul className="link-list">
              {start.map(([icon, label, cmd]) => {
                const key = keybindingFor(cmd, user)
                return (
                  <li key={cmd}>
                    <button className="link-btn" onClick={() => void executeCommand(cmd)}>
                      <i className={`codicon codicon-${icon}`} />
                      <span>{label}</span>
                      {key && <kbd>{formatKey(key)}</kbd>}
                    </button>
                  </li>
                )
              })}
            </ul>
          </section>
          <section>
            <h2>{t('Недавние рабочие области')}</h2>
            {recent.length === 0 ? (
              <p className="muted">{t('Пока нет. Откройте папку проекта — она появится здесь.')}</p>
            ) : (
              <ul className="link-list">
                {recent.slice(0, 10).map((w) => (
                  <li key={w.id}>
                    <button className="link-btn" title={w.folders.join('\n')} onClick={() => void invoke('workspace.open', { folders: w.folders })}>
                      <i className="codicon codicon-root-folder" />
                      <span>{w.name}</span>
                      <span className="muted small ellipsis">{w.folders[0]}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}

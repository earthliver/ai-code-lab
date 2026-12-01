import { t } from '@efpat/shared/i18n'
import { invoke } from '../ipc'
import { useApp } from '../state/app'
import { confirm } from '../workbench/Dialogs'
import { openSettings } from '../editors/types/settingsSections'
import { moduleFlag, modulePending, useModuleOn, type AppModule } from './registry'

/** Спросить о перезапуске: модуль с утилитой и расписаниями включается и выключается только так. */
async function askRestart(m: AppModule): Promise<void> {
  const r = await confirm(
    m.title(),
    t('Изменение вступит в силу после перезапуска приложения. Перезапустить сейчас?'),
    [
      { id: 'now', label: t('Перезапустить'), primary: true },
      { id: 'later', label: t('Позже') },
    ],
    'later',
  )
  if (r === 'now') await invoke('app.relaunch')
}

/** Общая карточка модуля в Настройках → «Модули»: галочка, описание, состояние, переход к его настройкам. */
export function ModuleCard({ m }: { m: AppModule }) {
  const s = useApp((st) => st.settings)
  const update = useApp((st) => st.updateSettings)
  const on = useModuleOn(m.id)
  if (!s) return null
  const flag = moduleFlag(s, m.id)
  const pending = modulePending(s, m.id)

  const toggle = async (enabled: boolean) => {
    if (!enabled && m.offWarning) {
      const r = await confirm(
        t('Выключить модуль «{name}»?', { name: m.title() }),
        m.offWarning(),
        [
          { id: 'off', label: t('Выключить'), primary: true },
          { id: 'cancel', label: t('Отмена') },
        ],
        'cancel',
      )
      if (r !== 'off') return
    }
    await update({ modules: { [m.id]: { enabled } } })
    if (m.restart) await askRestart(m)
  }

  const state = pending ? 'pending' : on ? 'on' : 'off'
  const stateText = pending ? (flag ? t('включится после перезапуска') : t('выключится после перезапуска')) : on ? t('работает') : t('выключен')
  return (
    <div className="module-card" data-module={m.id}>
      <div className="module-head">
        <label className="module-toggle">
          <input type="checkbox" checked={flag} onChange={(e) => void toggle(e.target.checked)} />
          <span className="module-title">
            <i className={`codicon codicon-${m.icon}`} /> {m.title()}
          </span>
        </label>
        <span className={`module-state ${state}`}>{stateText}</span>
      </div>
      <div className="muted small module-desc">{m.description()}</div>
      {(pending || (on && m.settingsSection)) && (
        <div className="module-actions">
          {pending && (
            <button className="btn small primary" onClick={() => void invoke('app.relaunch')}>
              <i className="codicon codicon-debug-restart" /> {t('Перезапустить')}
            </button>
          )}
          {on && m.settingsSection && (
            <button className="btn small" onClick={() => openSettings(m.settingsSection)}>
              <i className="codicon codicon-settings-gear" /> {t('Настройки модуля')}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

import { t } from '@efpat/shared/i18n'
import { useApp } from '../state/app'
import { openSettings } from '../editors/types/settingsSections'
import { appModule, moduleFlag } from './registry'
import type { ModuleId } from './types'

/** Вкладка выключенного модуля (осталась в сохранённой раскладке): что это и как включить. */
export function ModuleOff({ module }: { module: ModuleId }) {
  const m = appModule(module)
  const update = useApp((s) => s.updateSettings)
  const flag = useApp((s) => moduleFlag(s.settings, module))
  const name = m?.title() ?? module
  return (
    <div className="module-off">
      <i className={`codicon codicon-${m?.icon ?? 'extensions'}`} />
      <h2>{t('Модуль «{name}» выключен', { name })}</h2>
      <p className="muted">
        {flag && m?.restart ? t('Модуль включится после перезапуска приложения.') : t('Включите его в Настройках → «Модули», и вкладка заработает.')}
      </p>
      <div className="module-off-actions">
        {!flag && (
          <button className="btn primary" onClick={() => void update({ modules: { [module]: { enabled: true } } })}>
            {t('Включить')}
          </button>
        )}
        <button className="btn" onClick={() => openSettings('modules')}>
          {t('Модули…')}
        </button>
      </div>
    </div>
  )
}

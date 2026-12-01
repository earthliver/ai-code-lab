import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { deepMerge, normalizeSettings, type AppSettings, type DeepPartial } from '@efpat/shared'
import { t } from '@efpat/shared/i18n'
import { readJson, writeJsonAtomic } from './jsonFile'
import { log } from './log'

export class SettingsService extends EventEmitter<{ changed: [AppSettings] }> {
  private current: AppSettings
  private readonly file: string

  constructor(configDir: string) {
    super()
    this.file = join(configDir, 'settings.json')
    const { settings, problems } = normalizeSettings(readJson(this.file))
    if (problems.length) log.warn(`settings.json: разделы заменены значениями по умолчанию: ${problems.join(', ')}`)
    this.current = settings
  }

  get(): AppSettings {
    return this.current
  }

  update(patch: DeepPartial<AppSettings>): AppSettings {
    const { settings, problems } = normalizeSettings(deepMerge(this.current, patch))
    if (problems.length) throw Object.assign(new Error(t('Недопустимые значения настроек: {problems}', { problems: problems.join(', ') })), { code: 'BAD_SETTINGS' })
    this.current = settings
    writeJsonAtomic(this.file, settings)
    this.emit('changed', settings)
    return settings
  }
}

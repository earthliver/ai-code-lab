import { app } from 'electron'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'

/**
 * Где приложение хранит данные.
 * - config (%APPDATA%\AI Code Lab; macOS — ~/Library/Application Support/AI Code Lab) — небольшие ценные
 *   файлы: настройки, аккаунты, секреты, user.db.
 * - local (%LOCALAPPDATA%\AI Code Lab; macOS — <config>/Local) — тяжёлое и пересобираемое: индекс, логи,
 *   транскрипты, chromium.
 * EFPAT_DATA_DIR (тесты, пробы) переносит обе папки во временную, чтобы не трогать рабочие данные.
 */
export interface AppPaths {
  config: string
  local: string
  logs: string
  index: string
  transcripts: string
  homes: string
  backups: string
  chromium: string
}

const PRODUCT = 'AI Code Lab'

/**
 * Тяжёлые данные. macOS: ~/Library/Application Support/AI Code Lab/Local (не Caches — там и транскрипты, и
 * изолированные папки аккаунтов, система чистить их не должна), журналы — ~/Library/Logs/AI Code Lab.
 */
function localRootOf(): { root: string; logs?: string } {
  if (process.platform === 'darwin') return { root: join(app.getPath('userData'), 'Local'), logs: join(app.getPath('home'), 'Library', 'Logs', PRODUCT) }
  return { root: join(process.env.LOCALAPPDATA ?? join(app.getPath('home'), 'AppData', 'Local'), PRODUCT) }
}

export function resolveAppPaths(): AppPaths {
  const override = process.env.EFPAT_DATA_DIR
  const config = override ? join(override, 'config') : app.getPath('userData')
  const local = override ? { root: join(override, 'local') } : localRootOf()
  const localRoot = local.root
  const paths: AppPaths = {
    config,
    local: localRoot,
    logs: local.logs ?? join(localRoot, 'logs'),
    index: join(localRoot, 'index'),
    transcripts: join(localRoot, 'transcripts'),
    homes: join(localRoot, 'homes'),
    backups: join(localRoot, 'backups'),
    chromium: join(localRoot, 'chromium'),
  }
  for (const dir of Object.values(paths)) mkdirSync(dir, { recursive: true })
  return paths
}

/** Вызывать до события ready: переносит userData/sessionData. */
export function applyAppPaths(paths: AppPaths): void {
  app.setPath('userData', paths.config)
  app.setPath('sessionData', paths.chromium)
}

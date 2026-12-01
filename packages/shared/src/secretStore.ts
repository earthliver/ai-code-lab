/**
 * Где лежат секреты приложения (safeStorage Electron) — для текстов интерфейса: Windows — DPAPI учётки пользователя,
 * macOS — Связка ключей. Платформу передаёт вызывающий: окно знает её из адреса, main — из process.platform.
 */
import { t } from './i18n'

/** «DPAPI» / «Связка ключей» — в скобках после «зашифрованными» */
export function vaultName(platform: string): string {
  return platform === 'darwin' ? t('Связка ключей') : 'DPAPI'
}

/** «Windows (DPAPI)» / «macOS (Связка ключей)» — кто шифрует */
export function vaultOwner(platform: string): string {
  return platform === 'darwin' ? t('macOS (Связка ключей)') : 'Windows (DPAPI)'
}

import type { PortLike } from '@efpat/shared'
import { t } from '@efpat/shared/i18n'

/** parentPort утилиты Electron как PortLike для RpcPeer. */
export function parentPortLike(): PortLike {
  const parent = process.parentPort
  if (!parent) throw new Error(t('Модуль должен запускаться через utilityProcess.fork'))
  return {
    postMessage: (m) => parent.postMessage(m),
    onMessage: (listener) => {
      const h = (e: Electron.MessageEvent) => listener(e.data)
      parent.on('message', h)
      return () => parent.off('message', h)
    },
  }
}

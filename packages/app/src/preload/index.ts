import { contextBridge, ipcRenderer } from 'electron'
import { EVENT_CHANNELS, INVOKE_CHANNELS } from '@efpat/shared/channels'

// Единственная дверь из окна в приложение. Каналы — только из контракта.
const INVOKE = new Set<string>(INVOKE_CHANNELS)
const EVENTS = new Set<string>(EVENT_CHANNELS)

// ошибки ниже — только для разработчика (канал вне контракта); окно sandbox, словарь в preload не тянем
const api = {
  invoke(channel: string, req?: unknown): Promise<unknown> {
    if (!INVOKE.has(channel)) return Promise.reject(new Error(`Канал ${channel} не разрешён`)) // i18n-ignore: ошибка разработчика
    return ipcRenderer.invoke(channel, req)
  },
  on(channel: string, listener: (payload: unknown) => void): () => void {
    if (!EVENTS.has(channel)) throw new Error(`Событие ${channel} не разрешено`) // i18n-ignore: ошибка разработчика
    const h = (_e: Electron.IpcRendererEvent, payload: unknown) => listener(payload)
    ipcRenderer.on(channel, h)
    return () => ipcRenderer.off(channel, h)
  },
}

// Порты MessageChannel от engine/history пересылаются в главный мир окна.
ipcRenderer.on('efpat:port', (event, name: string) => {
  window.postMessage({ type: 'efpat:port', name }, window.location.origin, event.ports)
})

contextBridge.exposeInMainWorld('efpat', api)

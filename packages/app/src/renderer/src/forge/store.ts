import { create } from 'zustand'
import type { ForgeConnectionInfo } from '@efpat/shared/forge'
import { invoke, onEvent } from '../ipc'
import { useGit } from '../git/store'

/** Подключения к внешним Git-серверам (без токенов): «Аккаунты», метка «внешний», вкладки проекта и запроса. */
interface ForgeState {
  list: ForgeConnectionInfo[]
  loaded: boolean
  load(): Promise<void>
}

export const useForge = create<ForgeState>((set) => ({
  list: [],
  loaded: false,
  load: async () => {
    set({ list: await invoke('forge.connections.list'), loaded: true })
  },
}))

export function connectionOf(id: string | undefined): ForgeConnectionInfo | undefined {
  return id ? useForge.getState().list.find((c) => c.id === id) : undefined
}

// подключения сменились — метка «внешний» узнаёт сервер заново (список репозиториев без пересканирования папок)
onEvent('forge.changed', (list) => {
  useForge.setState({ list, loaded: true })
  void useGit.getState().load()
})

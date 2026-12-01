import { create } from 'zustand'
import type { AccountInfo, LoginState } from '@efpat/shared/accounts'
import { t } from '@efpat/shared/i18n'
import { invoke, onEvent } from '../ipc'
import { engineCall, onEngineEvent } from '../engine/client'
import { notify } from '../state/notify'

/** Аккаунты (из main, без секретов) и идущие входы (из движка). */
interface AccountsState {
  list: AccountInfo[]
  loaded: boolean
  logins: Record<string, LoginState>
  checking: Record<string, boolean>
  load: () => Promise<void>
}

export const useAccounts = create<AccountsState>((set) => ({
  list: [],
  loaded: false,
  logins: {},
  checking: {},
  load: async () => {
    try {
      set({ list: await invoke('accounts.list'), loaded: true })
    } catch (e) {
      notify('error', t('Аккаунты не загрузились: {error}', { error: (e as Error).message }))
    }
  },
}))

onEvent('accounts.changed', (list) => useAccounts.setState({ list, loaded: true }))

// события входа приходят из движка
onEngineEvent<LoginState>('login.updated', (s) => useAccounts.setState((st) => ({ logins: { ...st.logins, [s.accountId]: s } })))

export function accountById(id: string | undefined): AccountInfo | undefined {
  return id ? useAccounts.getState().list.find((a) => a.id === id) : undefined
}

export async function checkAccount(id: string, quiet = false): Promise<boolean> {
  useAccounts.setState((s) => ({ checking: { ...s.checking, [id]: true } }))
  try {
    const r = await engineCall<{ ok: boolean; message: string }>('account.check', { id })
    if (!quiet) notify(r.ok ? 'info' : 'warning', r.message)
    return r.ok
  } catch (e) {
    notify('error', (e as Error).message)
    return false
  } finally {
    useAccounts.setState((s) => {
      const checking = { ...s.checking }
      delete checking[id]
      return { checking }
    })
  }
}

export async function startLogin(id: string): Promise<void> {
  try {
    const s = await engineCall<LoginState>('login.start', { id })
    useAccounts.setState((st) => ({ logins: { ...st.logins, [id]: s } }))
    if (s.state === 'failed') notify('error', s.error ?? t('Вход не начался'))
    else if (s.url) void invoke('shell.openExternal', { url: s.url })
  } catch (e) {
    notify('error', (e as Error).message)
  }
}

export async function submitLoginCode(id: string, code: string): Promise<void> {
  try {
    const s = await engineCall<LoginState>('login.code', { id, code })
    useAccounts.setState((st) => ({ logins: { ...st.logins, [id]: s } }))
  } catch (e) {
    notify('error', (e as Error).message)
  }
}

export function cancelLogin(id: string): void {
  void engineCall('login.cancel', { id }).catch(() => undefined)
  useAccounts.setState((st) => {
    const logins = { ...st.logins }
    delete logins[id]
    return { logins }
  })
}

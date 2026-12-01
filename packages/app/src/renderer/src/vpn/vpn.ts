// «Работать только при подключённом VPN» в окне: состояние от main (vpn.changed), значок в строке состояния, сообщения
// при обрыве и возврате сети. Сами запросы закрывают движок и «Агенты» — окно только показывает.
import { create } from 'zustand'
import { vpnLostText, type VpnState } from '@efpat/shared'
import { t } from '@efpat/shared/i18n'
import { invoke, onEvent } from '../ipc'
import { notify } from '../state/notify'
import { useStatus } from '../state/status'
import { registerCommands } from '../commands/registry'
import { openSettings } from '../editors/types/settingsSections'

export const useVpn = create<{ state: VpnState | null }>(() => ({ state: null }))

const ITEM = 'vpn'

/** Подпись значка и подсказка по состоянию. */
export function vpnStatusText(s: VpnState): { text: string; tooltip: string; kind: 'normal' | 'error' } {
  const target = s.target || t('адрес не задан')
  if (s.up)
    return {
      text: 'VPN',
      tooltip: [t('Внутренняя сеть есть: {target} ответил ({address})', { target, address: s.address ?? '—' }), t('Щелчок — проверить сейчас')].join('\n'),
      kind: 'normal',
    }
  return {
    text: t('нет VPN'),
    tooltip: [t('Внутренней сети нет: {reason}', { reason: s.reason ?? '—' }), t('Запросы к моделям не отправляются.'), t('Щелчок — проверить сейчас')].join('\n'),
    kind: 'error',
  }
}

function render(s: VpnState): void {
  const status = useStatus.getState()
  if (!s.required) {
    status.removeItem(ITEM)
    return
  }
  const v = vpnStatusText(s)
  status.setItem({ id: ITEM, alignment: 'left', priority: 1000, icon: s.up ? 'shield' : 'debug-disconnect', text: v.text, tooltip: v.tooltip, kind: v.kind, command: 'vpn.check' })
}

/** Проверить сейчас: по щелчку, команде и событиям сети окна. */
export async function checkVpn(): Promise<VpnState | null> {
  try {
    const s = await invoke('vpn.check')
    apply(s)
    return s
  } catch {
    return null
  }
}

function apply(next: VpnState): void {
  const prev = useVpn.getState().state
  useVpn.setState({ state: next })
  render(next)
  if (!prev || !next.required) return
  if (prev.up && !next.up) notify('warning', vpnLostText(), [{ label: t('Настройки VPN'), run: () => openSettings('vpn') }])
  else if (!prev.up && next.up) notify('info', t('VPN подключён — запросы к моделям снова отправляются.'))
}

let started = false

export function startVpn(): void {
  if (started) return
  started = true
  void invoke('vpn.state').then(apply, () => undefined)
  onEvent('vpn.changed', apply)
  // сеть окна поменялась (док, Wi-Fi, VPN-клиент) — проверить, не дожидаясь таймера
  window.addEventListener('online', () => void checkVpn())
  window.addEventListener('offline', () => void checkVpn())
  registerCommands([{ id: 'vpn.check', title: t('VPN: проверить сейчас'), category: t('Сеть'), icon: 'shield', run: () => void checkVpn() }])
}

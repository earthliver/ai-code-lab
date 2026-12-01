// «Работать только при подключённом VPN» в движке: состояние присылает main (vpn.set); без сети ни процесс агента, ни
// сообщение, ни разовый запрос, ни проверка аккаунта не уходят.
import { vpnBlocked, vpnDownText } from '@efpat/shared'
import type { EngineContext } from './context'

/** Бросает VPN_DOWN, если проверка включена, а внутренней сети нет. */
export function assertVpn(ctx: Pick<EngineContext, 'vpn'>): void {
  if (vpnBlocked(ctx.vpn)) throw Object.assign(new Error(vpnDownText()), { code: 'VPN_DOWN' })
}

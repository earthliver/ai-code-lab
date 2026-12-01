// Раздел «VPN» в «Настройках»: работать только при подключённой внутренней сети, адрес и порт проверки, интервал,
// состояние и «Проверить сейчас».
import { useState } from 'react'
import type { AppSettings } from '@efpat/shared'
import { locale, t } from '@efpat/shared/i18n'
import { LazyInput, Row } from '../editors/types/settingsParts'
import { checkVpn, useVpn } from './vpn'

export function VpnSettings({ s, update }: { s: AppSettings; update: (patch: { vpn: Partial<AppSettings['vpn']> }) => Promise<unknown> | void }) {
  const state = useVpn((x) => x.state)
  const [checking, setChecking] = useState(false)
  const num = (v: string, d: number, min: number, max: number) => {
    const n = Math.round(Number(v))
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d
  }
  const check = async () => {
    setChecking(true)
    await checkVpn()
    setChecking(false)
  }
  return (
    <>
      <Row
        label={t('Работать только при подключённом VPN')}
        hint={t('Без внутренней сети (офис или VPN) запросы к моделям и проверки аккаунтов не отправляются; если сеть пропала — идущие ходы останавливаются, а в чат приходит предупреждение.')}
      >
        <input type="checkbox" checked={s.vpn.required} onChange={(e) => void update({ vpn: { required: e.target.checked } })} />
      </Row>
      <Row
        label={t('Адрес проверки')}
        hint={t('Узел внутренней сети (офис или VPN). Пусто — контроллер вашего домена Windows. Проверяется только TCP-подключение по приватному адресу, без учётных данных.')}
      >
        <LazyInput value={s.vpn.host} placeholder={t('домен Windows')} onCommit={(v) => void update({ vpn: { host: v.trim() } })} />
      </Row>
      <Row label={t('Порт')} hint={t('389 — LDAP контроллера домена')}>
        <LazyInput width={80} value={String(s.vpn.port)} onCommit={(v) => void update({ vpn: { port: num(v, s.vpn.port, 1, 65535) } })} />
      </Row>
      <Row label={t('Проверять каждые, с')} hint={t('От 5 до 600 секунд. Перед обрывом сессий — ещё две попытки')}>
        <LazyInput width={80} value={String(s.vpn.intervalSec)} onCommit={(v) => void update({ vpn: { intervalSec: num(v, s.vpn.intervalSec, 5, 600) } })} />
      </Row>
      <Row label={t('Состояние')}>
        <div className="vpn-state">
          {!state ? (
            <span className="muted">{t('Ещё не проверялось')}</span>
          ) : state.up ? (
            <span className="vpn-up">
              <i className="codicon codicon-pass-filled" /> {t('Внутренняя сеть есть')}
              {state.address ? ` · ${state.target} → ${state.address}` : ''}
            </span>
          ) : (
            <span className="vpn-down">
              <i className="codicon codicon-error" /> {t('Сети нет: {reason}', { reason: state.reason ?? '—' })}
            </span>
          )}
          {state?.at ? <span className="muted small"> · {new Date(state.at).toLocaleTimeString(locale())}</span> : null}{' '}
          <button className="btn small" disabled={checking} onClick={() => void check()}>
            <i className={`codicon codicon-${checking ? 'loading codicon-modifier-spin' : 'refresh'}`} /> {t('Проверить сейчас')}
          </button>
          {!s.vpn.required && <div className="muted small">{t('Проверка выключена: запросы уходят при любой сети.')}</div>}
        </div>
      </Row>
    </>
  )
}

import { useEffect, useState } from 'react'
import type { ForgeConnectionInfo, ForgeKind } from '@efpat/shared/forge'
import { locale, t } from '@efpat/shared/i18n'
import { invoke } from '../ipc'
import { notify } from '../state/notify'
import { confirm } from '../workbench/Dialogs'
import { useForge } from './store'
import { openServerProject } from './clone'
import { vaultName } from '@efpat/shared/secretStore'
import { os } from '../platform'

const KIND_LABEL: Record<ForgeKind, string> = { gitlab: 'GitLab', github: 'GitHub' }
const KIND_ICON: Record<ForgeKind, string> = { gitlab: 'source-control', github: 'github' }
const DEFAULT_URL: Record<ForgeKind, string> = { gitlab: 'https://gitlab.com', github: 'https://github.com' }

const when = (ms?: number) => (ms ? new Date(ms).toLocaleString(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '')

/** Дней до конца срока токена; нет срока — null. */
function daysLeft(iso?: string | null): number | null {
  if (!iso) return null
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? Math.ceil((ms - Date.now()) / 86_400_000) : null
}

/** Страница создания токена с нужными правами (адрес — грубо из введённого, main проверит точно). */
function tokenPage(kind: ForgeKind, url: string): string | null {
  let u: URL
  try {
    u = new URL(/^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`)
  } catch {
    return null
  }
  if (u.protocol !== 'https:') return null
  const base = `${u.origin}${u.pathname.replace(/\/+$/, '').replace(/\/api\/v[34].*$/, '').replace(/\/-\/.*$/, '')}`
  if (kind === 'gitlab') return `${base}/-/user_settings/personal_access_tokens?name=AI%20Code%20Lab&scopes=api`
  return `${/github\.com$/i.test(u.hostname) ? 'https://github.com' : u.origin}/settings/tokens/new?description=AI%20Code%20Lab&scopes=repo`
}

function useBusy() {
  const [busy, setBusy] = useState<string | null>(null)
  const run = async (what: string, fn: () => Promise<unknown>) => {
    setBusy(what)
    try {
      await fn()
    } catch (e) {
      notify('error', (e as Error).message)
    } finally {
      setBusy(null)
    }
  }
  return { busy, run }
}

/** Форма: адрес сервера и токен. Сохраняется только после проверки на сервере (main). */
function ConnectForm({ kind, conn, onDone }: { kind: ForgeKind; conn?: ForgeConnectionInfo; onDone: () => void }) {
  const [url, setUrl] = useState(conn?.baseUrl ?? DEFAULT_URL[kind])
  const [token, setToken] = useState('')
  const { busy, run } = useBusy()
  const page = tokenPage(kind, url)
  const save = () =>
    run('save', async () => {
      const info = await invoke('forge.connections.save', { ...(conn ? { id: conn.id } : {}), kind, baseUrl: url.trim(), token: token.trim() })
      setToken('')
      notify('info', t('Подключено: {server} — {user}', { server: info.baseUrl, user: info.user?.name ?? '' }))
      onDone()
    })
  return (
    <div className="acc-keyform forge-form">
      <input className="input" spellCheck={false} placeholder={DEFAULT_URL[kind]} value={url} disabled={!!conn} onChange={(e) => setUrl(e.target.value)} />
      <input
        className="input"
        type="password"
        autoComplete="off"
        spellCheck={false}
        placeholder={kind === 'gitlab' ? 'glpat-…' : 'ghp_… / github_pat_…'}
        value={token}
        onChange={(e) => setToken(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && token.trim() && url.trim() && void save()}
        autoFocus
      />
      <button className="btn primary small" disabled={!!busy || !token.trim() || !url.trim()} onClick={() => void save()}>
        <i className={`codicon codicon-${busy ? 'loading codicon-modifier-spin' : 'check'}`} /> {t('Проверить и сохранить')}
      </button>
      <button className="btn small" onClick={onDone}>
        {t('Отмена')}
      </button>
      {page && (
        <div className="muted small forge-form-help">
          {kind === 'gitlab'
            ? t('Нужен личный токен с правом api (только чтение — read_api: без комментариев и слияния).')
            : t('Нужен токен с правом repo (classic) или fine-grained с доступом к нужным репозиториям.')}{' '}
          <button className="link-btn" onClick={() => void invoke('shell.openExternal', { url: page })}>
            {t('Создать токен на сервере')}
          </button>
        </div>
      )}
    </div>
  )
}

function ServerCard({ c }: { c: ForgeConnectionInfo }) {
  const [editing, setEditing] = useState(false)
  const { busy, run } = useBusy()
  const days = daysLeft(c.expiresAt)
  const ok = c.lastCheckOk !== false
  return (
    <div className="acc-card forge-card">
      <div className="acc-head">
        <i className={`codicon codicon-${KIND_ICON[c.kind]}`} />
        <span className="acc-label">
          {KIND_LABEL[c.kind]} · {c.webHost}
        </span>
        {!c.canWrite && <span className="chip">{t('только чтение')}</span>}
      </div>
      <div className={`acc-status ${ok ? 'ok' : 'bad'}`}>
        <i className={`codicon codicon-${ok ? 'pass-filled' : 'error'}`} /> <b>{ok ? t('подключено') : t('не принято')}</b>
        {c.user && (
          <span>
            {' '}
            · {c.user.name} (@{c.user.username})
          </span>
        )}
        {c.hint && <span className="muted"> · {c.hint}</span>}
        {c.lastCheckAt && <span className="muted small"> · {t('проверено {when}', { when: when(c.lastCheckAt) })}</span>}
      </div>
      <div className="acc-meta">
        <code>{c.baseUrl}</code>
        {c.serverVersion && <span className="muted small"> · {t('версия {v}', { v: c.serverVersion })}</span>}
        {c.scopes && c.scopes.length > 0 && <span className="muted small"> · {t('права: {scopes}', { scopes: c.scopes.join(', ') })}</span>}
      </div>
      {days !== null && days <= 14 && (
        <div className={`acc-note ${days <= 0 ? 'bad' : ''}`}>{days <= 0 ? t('Срок токена истёк — создайте новый и замените') : t('Срок токена истекает через {n} дн.', { n: days })}</div>
      )}
      {!ok && c.error && <div className="acc-note">{c.error}</div>}
      {editing ? (
        <ConnectForm kind={c.kind} conn={c} onDone={() => setEditing(false)} />
      ) : (
        <div className="acc-actions">
          <button className="btn small" disabled={!!busy} onClick={() => void run('test', () => invoke('forge.connections.test', { id: c.id }))}>
            <i className={`codicon codicon-${busy === 'test' ? 'loading codicon-modifier-spin' : 'debug-restart'}`} /> {t('Проверить')}
          </button>
          <button className="btn small" disabled={!ok} onClick={() => void openServerProject(c.id)}>
            <i className="codicon codicon-remote-explorer" /> {t('Открыть проект…')}
          </button>
          <button className="btn small" onClick={() => setEditing(true)}>
            <i className="codicon codicon-key" /> {t('Заменить токен')}
          </button>
          <button className="btn small" onClick={() => void invoke('shell.openExternal', { url: c.baseUrl })}>
            <i className="codicon codicon-link-external" /> {t('Открыть сервер')}
          </button>
          <button
            className="btn small"
            disabled={!!busy}
            onClick={() =>
              void run('remove', async () => {
                const go = await confirm(t('Забыть подключение'), t('Забыть подключение к {server}? Токен будет удалён с этого компьютера (на сервере он останется — отзовите его там).', { server: c.baseUrl }), [
                  { id: 'go', label: t('Забыть'), primary: true },
                  { id: 'cancel', label: t('Отмена') },
                ])
                if (go === 'go') await invoke('forge.connections.remove', { id: c.id })
              })
            }
          >
            <i className="codicon codicon-trash" /> {t('Забыть')}
          </button>
        </div>
      )}
    </div>
  )
}

/** «Аккаунты» → «Git-серверы»: GitLab и GitHub по личному токену. Git по-прежнему ходит по SSH-ключу. */
export function ServersSection() {
  const list = useForge((s) => s.list)
  const loaded = useForge((s) => s.loaded)
  const [adding, setAdding] = useState<ForgeKind | null>(null)
  useEffect(() => {
    if (!loaded) void useForge.getState().load().catch((e: Error) => notify('error', e.message))
  }, [loaded])
  return (
    <>
      <p className="muted small">
        {t('Запросы на слияние, ветки, коммиты и пайплайны сервера, клонирование из списка проектов. Токен хранится зашифрованным ({vault}) и уходит только на адрес своего сервера; клонирование и push — по вашему SSH-ключу, как раньше.', { vault: vaultName(os()) })}
      </p>
      <div className="acc-list">
        {list.map((c) => (
          <ServerCard key={c.id} c={c} />
        ))}
      </div>
      {adding ? (
        <div className="acc-card forge-card">
          <div className="acc-head">
            <i className={`codicon codicon-${KIND_ICON[adding]}`} />
            <span className="acc-label">{t('Новое подключение: {kind}', { kind: KIND_LABEL[adding] })}</span>
          </div>
          <ConnectForm kind={adding} onDone={() => setAdding(null)} />
        </div>
      ) : (
        <div className="acc-actions">
          <button className="btn small" onClick={() => setAdding('gitlab')}>
            <i className="codicon codicon-add" /> {t('Подключить GitLab')}
          </button>
          <button className="btn small" onClick={() => setAdding('github')}>
            <i className="codicon codicon-github" /> {t('Подключить GitHub')}
          </button>
        </div>
      )}
    </>
  )
}

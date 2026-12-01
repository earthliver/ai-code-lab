import { useEffect, useState } from 'react'
import { locale, t } from '@efpat/shared/i18n'
import {
  KIMI_ENDPOINTS,
  PROVIDER_ORDER,
  PROVIDERS,
  accountUsable,
  authOf,
  kimiEndpointOf,
  modelOptionsOf,
  type AccountInfo,
  type NetCheck,
} from '@efpat/shared/accounts'
import type { ProviderKind } from '@efpat/shared/agent'
import { invoke } from '../ipc'
import { accountsSections } from './sections'
import { useApp } from '../state/app'
import { notify } from '../state/notify'
import { askText, confirm } from '../workbench/Dialogs'
import { openEditor, type EditorProps } from '../editors/registry'
import { cancelLogin, checkAccount, startLogin, submitLoginCode, useAccounts } from './store'
import { newChatWith } from './chat'
import { ServersSection } from '../forge/ServersSection'
import { openSettings } from '../editors/types/settingsSections'
import type { TerminalParams } from '../editors/terminal/TerminalEditor'
import { vaultName, vaultOwner } from '@efpat/shared/secretStore'
import { os } from '../platform'

const PROXY_MODE: Record<string, string> = { env: t('из переменных окружения'), manual: t('задан вручную'), direct: t('напрямую, без прокси') }

const when = (ts: number) => new Date(ts).toLocaleString(locale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

/** Ввод ключа: поле-пароль, значение живёт только в этом поле и уходит в main (там шифруется). */
function KeyForm({ a, onDone }: { a: AccountInfo; onDone: () => void }) {
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const optional = authOf(a) === 'endpoint'
  const save = async () => {
    setBusy(true)
    try {
      await invoke('accounts.setKey', { id: a.id, key })
      setKey('')
      onDone()
      if (key.trim()) void checkAccount(a.id)
    } catch (e) {
      notify('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="acc-keyform">
      <input
        className="input"
        type="password"
        autoComplete="off"
        spellCheck={false}
        placeholder={a.provider === 'anthropic-api' ? 'sk-ant-…' : a.provider === 'openai-api' ? 'sk-…' : t('ключ сервера (если нужен)')}
        value={key}
        onChange={(e) => setKey(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && void save()}
        autoFocus
      />
      <button className="btn primary small" disabled={busy || (!key.trim() && !optional && !a.hasKey)} onClick={() => void save()}>
        {key.trim() ? t('Сохранить и проверить') : a.hasKey ? t('Удалить ключ') : t('Сохранить')}
      </button>
      <button className="btn small" onClick={onDone}>
        {t('Отмена')}
      </button>
      <div className="muted small acc-keynote">{t('Ключ шифруется {vault} и после сохранения больше не показывается — только начало и конец.', { vault: vaultOwner(os()) })}</div>
    </div>
  )
}

function LoginPanel({ a }: { a: AccountInfo }) {
  const login = useAccounts((s) => s.logins[a.id])
  const [code, setCode] = useState('')
  if (!login || login.state === 'connected' || login.state === 'cancelled') return null
  return (
    <div className={`acc-login ${login.state}`}>
      {login.state === 'starting' && (
        <div>
          <i className="codicon codicon-loading codicon-modifier-spin" /> {t('Запуск входа…')}
        </div>
      )}
      {login.url && (login.state === 'waiting' || login.state === 'checking') && (
        <>
          <div>
            {t('1. Откройте страницу входа:')}{' '}
            <button className="link-btn" onClick={() => void invoke('shell.openExternal', { url: login.url! })}>
              {t('открыть в браузере')}
            </button>
            <button className="icon-btn" title={t('Скопировать ссылку')} onClick={() => void navigator.clipboard.writeText(login.url!)}>
              <i className="codicon codicon-copy" />
            </button>
          </div>
          {login.userCode && (
            <div>
              {t('2. Введите на странице код:')} <b className="acc-usercode">{login.userCode}</b>
              <button className="icon-btn" title={t('Скопировать код')} onClick={() => void navigator.clipboard.writeText(login.userCode!)}>
                <i className="codicon codicon-copy" />
              </button>
              <div className="muted small">{t('Окно закроется само, когда вход завершится.')}</div>
            </div>
          )}
          {login.needsCode && (
            <div className="acc-codeform">
              {t('2. Войдите и вставьте код со страницы:')}
              <input className="input" value={code} spellCheck={false} autoComplete="off" onChange={(e) => setCode(e.target.value)} placeholder={t('код со страницы Anthropic')} />
              <button
                className="btn primary small"
                disabled={!code.trim() || login.state === 'checking'}
                onClick={() => {
                  void submitLoginCode(a.id, code)
                  setCode('')
                }}
              >
                {t('Отправить')}
              </button>
            </div>
          )}
        </>
      )}
      {login.state === 'checking' && (
        <div>
          <i className="codicon codicon-loading codicon-modifier-spin" /> {t('Проверяем вход…')}
        </div>
      )}
      {login.error && <div className="acc-error">{login.error}</div>}
      <div>
        <button className="btn small" onClick={() => cancelLogin(a.id)}>
          {login.state === 'failed' ? t('Закрыть') : t('Отменить вход')}
        </button>
      </div>
    </div>
  )
}

/**
 * Основной вход Claude Code, если его нет (коллега без Claude Code): вкладка терминала с claude.exe приложения и
 * `claude auth login` — вход ведёт сам Claude Code в ~\.claude, приложение файлов входа не касается.
 */
function loginMainClaude(): void {
  openEditor('terminal', {
    termId: 'claude-main-login',
    title: t('Вход в Claude Code'),
    claude: { args: ['auth', 'login', '--claudeai'] },
  } satisfies TerminalParams)
}

function AccountCard({ a }: { a: AccountInfo }) {
  const spec = PROVIDERS[a.provider]
  const auth = authOf(a)
  const checking = useAccounts((s) => !!s.checking[a.id])
  const login = useAccounts((s) => s.logins[a.id])
  const [keyForm, setKeyForm] = useState(false)
  const unusable = accountUsable(a)
  const models = modelOptionsOf(a)
  const chatModel = auth !== 'claude-main' && auth !== 'claude-login'

  const rename = async () => {
    const name = await askText(t('Название аккаунта'), t('Как показывать этот аккаунт в чатах:'), a.label)
    if (name?.trim()) void invoke('accounts.update', { id: a.id, patch: { label: name.trim() } }).catch((e: Error) => notify('error', e.message))
  }
  const remove = async () => {
    const r = await confirm(
      t('Удалить аккаунт'),
      t('Удалить «{label}»?', { label: a.label }),
      [
        { id: 'delete', label: t('Удалить'), primary: true },
        { id: 'cancel', label: t('Отмена') },
      ],
      'cancel',
      a.isolated ? t('Вход этого аккаунта (его отдельная папка) будет удалён. Журналы чатов останутся в истории.') : t('Ключ будет удалён. Журналы чатов останутся в истории.'),
    )
    if (r === 'delete') void invoke('accounts.remove', { id: a.id }).catch((e: Error) => notify('error', e.message))
  }
  const changeUrl = async () => {
    const u = await askText(t('Адрес сервера'), t('OpenAI-совместимый адрес (до /v1):'), a.baseUrl ?? '', 'http://localhost:11434/v1')
    if (u?.trim()) void invoke('accounts.update', { id: a.id, patch: { baseUrl: u.trim() } }).then(() => checkAccount(a.id), (e: Error) => notify('error', e.message))
  }

  return (
    <div className={`acc-card ${a.provider}`}>
      <div className="acc-head">
        <i className={`codicon codicon-${spec.icon}`} />
        <span className="acc-label">{a.label}</span>
        <div className="spacer" />
        {!a.builtin && (
          <button className="icon-btn" title={t('Переименовать')} onClick={() => void rename()}>
            <i className="codicon codicon-edit" />
          </button>
        )}
        {!a.builtin && (
          <button className="icon-btn" title={t('Удалить аккаунт')} onClick={() => void remove()}>
            <i className="codicon codicon-trash" />
          </button>
        )}
      </div>
      <div className="acc-meta muted small">
        {spec.title}
        {a.identity?.email && <> · {a.identity.email}</>}
        {a.identity?.organization && <> · {a.identity.organization}</>}
        {a.identity?.plan && <> · {a.identity.plan}</>}
        {a.keyHint && (
          <>
            {' '}
            · {t('ключ')} <code>{a.keyHint}</code>
          </>
        )}
        {a.baseUrl && (
          <>
            {' '}
            · <code>{a.baseUrl}</code>
          </>
        )}
        {a.builtin && <> · {t('вход Claude Code (~\\.claude), приложение его только использует')}</>}
        {a.isolated && <> · {t('свой вход в отдельной папке')}</>}
        {auth === 'codex-login' && <> · {t('вход Codex (~\\.codex), приложение его только использует')}</>}
      </div>
      <div className={`acc-status ${a.check ? (a.check.ok ? 'ok' : 'bad') : 'none'}`}>
        <i className={`codicon codicon-${checking ? 'loading codicon-modifier-spin' : a.check ? (a.check.ok ? 'pass-filled' : 'error') : 'circle-large-outline'}`} />
        {checking ? t('Проверяем…') : a.check ? `${a.check.ok && a.identity?.email ? t('Вход проверен') : a.check.message} · ${when(a.check.at)}` : t('Не проверялся')}
      </div>
      {a.provider === 'grok-subscription' && <div className="acc-note">{t('Grok — чат без инструментов и доступа к файлам.')}</div>}
      {a.provider === 'local-openai' && <div className="acc-note">{t('Адреса на этой машине и в частной сети — напрямую, облачные сервисы — через прокси из «Сети».')}</div>}
      {a.provider === 'kimi-code' && <div className="acc-note">{t('Ключ Kimi Code работает только через Claude Code.')}</div>}
      {spec.unavailable && <div className="acc-note">{spec.unavailable}</div>}

      <div className="acc-row">
        {chatModel && models.length > 0 && (
          <label className="acc-field">
            {t('Модель')}
            <select
              className="select small"
              value={a.model ?? models[0]?.value ?? ''}
              onChange={(e) => void invoke('accounts.update', { id: a.id, patch: { model: e.target.value } }).catch((er: Error) => notify('error', er.message))}
            >
              {a.model && !models.some((m) => m.value === a.model) && <option value={a.model}>{a.model}</option>}
              {models.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.displayName}
                </option>
              ))}
            </select>
          </label>
        )}
        {a.provider === 'kimi-code' && (
          <label className="acc-field">
            {t('Адрес')}
            <select
              className="select small"
              value={kimiEndpointOf(a)}
              onChange={(e) => void invoke('accounts.update', { id: a.id, patch: { baseUrl: e.target.value } }).catch((er: Error) => notify('error', er.message))}
            >
              {KIMI_ENDPOINTS.map((u) => (
                <option key={u} value={u}>
                  {u.includes('kimi.ai') ? t('Международный — {host}', { host: new URL(u).host }) : t('Китай — {host}', { host: new URL(u).host })}
                </option>
              ))}
            </select>
          </label>
        )}
        {a.provider === 'anthropic-api' && (
          <label className="acc-field" title={t('Тот же ключ, но агент Claude Code с инструментами и разрешениями (в чате — переключатель «Агент»)')}>
            <input
              type="checkbox"
              checked={!!a.agentMode}
              onChange={(e) => void invoke('accounts.update', { id: a.id, patch: { agentMode: e.target.checked } }).catch((er: Error) => notify('error', er.message))}
            />
            {t('Разрешить агента Claude Code на этом ключе')}
          </label>
        )}
      </div>

      {keyForm && <KeyForm a={a} onDone={() => setKeyForm(false)} />}
      <LoginPanel a={a} />

      <div className="acc-actions">
        <button className="btn small" disabled={checking || !!spec.unavailable} onClick={() => void checkAccount(a.id)}>
          <i className="codicon codicon-pulse" /> {t('Проверить')}
        </button>
        {(auth === 'api-key' || auth === 'endpoint') && !keyForm && (
          <button className="btn small" onClick={() => setKeyForm(true)}>
            <i className="codicon codicon-key" /> {a.hasKey ? t('Сменить ключ') : auth === 'endpoint' ? t('Ключ (необязательно)') : t('Ввести ключ')}
          </button>
        )}
        {auth === 'endpoint' && (
          <button className="btn small" onClick={() => void changeUrl()}>
            <i className="codicon codicon-link" /> {t('Адрес')}
          </button>
        )}
        {auth === 'claude-main' && a.check && !a.check.ok && (
          <button className="btn small primary" title={t('Откроет вкладку терминала с Claude Code приложения: вход делает сам Claude Code, затем нажмите «Проверить»')} onClick={() => loginMainClaude()}>
            <i className="codicon codicon-sign-in" /> {t('Войти в Claude Code')}
          </button>
        )}
        {(auth === 'claude-login' || auth === 'grok-login') && (!login || login.state === 'failed' || login.state === 'cancelled' || login.state === 'connected') && (
          <button className={`btn small ${a.signedIn ? '' : 'primary'}`} onClick={() => void startLogin(a.id)}>
            <i className="codicon codicon-sign-in" /> {a.signedIn ? t('Войти заново') : t('Войти')}
          </button>
        )}
        <div className="spacer" />
        <button className="btn small" disabled={!!unusable} title={unusable ?? t('Открыть новый чат с этим аккаунтом')} onClick={() => newChatWith(a)}>
          <i className="codicon codicon-comment-discussion" /> {t('Новый чат')}
        </button>
      </div>
    </div>
  )
}

function AddProvider({ kind }: { kind: ProviderKind }) {
  const spec = PROVIDERS[kind]
  const list = useAccounts((s) => s.list)
  const taken = spec.single && list.some((a) => a.provider === kind)
  const add = async () => {
    let baseUrl: string | undefined
    if (kind === 'local-openai') {
      const u = await askText(t('Локальная модель'), t('OpenAI-совместимый адрес сервера (до /v1):'), 'http://localhost:11434/v1', 'http://localhost:11434/v1')
      if (!u?.trim()) return
      baseUrl = u.trim()
    }
    try {
      const a = await invoke('accounts.add', { provider: kind, baseUrl })
      const auth = authOf(a)
      notify(
        'info',
        auth === 'api-key'
          ? t('Добавлен аккаунт «{label}» — введите ключ', { label: a.label })
          : auth === 'endpoint'
            ? t('Добавлен аккаунт «{label}»', { label: a.label })
            : auth === 'codex-login'
              ? t('Добавлен аккаунт «{label}» — проверяем вход Codex', { label: a.label })
              : t('Добавлен аккаунт «{label}» — нажмите «Войти»', { label: a.label }),
      )
      if (auth === 'endpoint' || auth === 'codex-login') void checkAccount(a.id)
    } catch (e) {
      notify('error', (e as Error).message)
    }
  }
  const label = kind === 'claude-subscription' ? t('Claude — дополнительный аккаунт') : spec.title
  return (
    <div className={`acc-add ${spec.unavailable ? 'disabled' : ''}`}>
      <div className="acc-head">
        <i className={`codicon codicon-${spec.icon}`} />
        <span className="acc-label">{label}</span>
      </div>
      <div className="muted small">
        {kind === 'claude-subscription' ? t('Ещё одна подписка Claude: свой вход по ссылке и коду, в отдельной папке — основной вход не затрагивается.') : spec.description}
      </div>
      {spec.unavailable && <div className="acc-note">{spec.unavailable}</div>}
      <div className="acc-actions">
        <button className="btn small" disabled={!!spec.unavailable || taken} title={taken ? t('Такой аккаунт уже добавлен') : undefined} onClick={() => void add()}>
          <i className="codicon codicon-add" /> {taken ? t('Уже добавлен') : t('Добавить')}
        </button>
      </div>
    </div>
  )
}

function NetworkSection() {
  const proxy = useApp((s) => s.settings?.proxy)
  const [results, setResults] = useState<NetCheck[] | null>(null)
  const [busy, setBusy] = useState(false)
  const run = async () => {
    setBusy(true)
    try {
      setResults(await invoke('net.check', {}))
    } catch (e) {
      notify('error', (e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <div className="muted">
        {t('Прокси:')} <b>{PROXY_MODE[proxy?.mode ?? 'env']}</b>
        {proxy?.mode === 'manual' && proxy.url ? ` (${proxy.url})` : ''}. {t('Локальные модели ходят напрямую.')}{' '}
        <button className="link-btn" onClick={() => openSettings('network')}>
          {t('Настройки прокси')}
        </button>
      </div>
      <div className="acc-actions">
        <button className="btn small" disabled={busy} onClick={() => void run()}>
          <i className={`codicon codicon-${busy ? 'loading codicon-modifier-spin' : 'globe'}`} /> {t('Проверить сеть')}
        </button>
      </div>
      {results && (
        <table className="acc-net">
          <tbody>
            {results.map((r) => (
              <tr key={r.host} className={r.ok ? 'ok' : 'bad'}>
                <td>
                  <i className={`codicon codicon-${r.ok ? 'pass-filled' : 'error'}`} />
                </td>
                <td>
                  <code>{r.host}</code>
                </td>
                <td>{r.message}</td>
                <td className="muted">{t('{ms} мс', { ms: r.ms })}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  )
}

export function AccountsEditor(_props: EditorProps<object>) {
  const list = useAccounts((s) => s.list)
  const loaded = useAccounts((s) => s.loaded)
  useEffect(() => {
    if (!loaded) void useAccounts.getState().load()
  }, [loaded])
  const sorted = [...list].sort((a, b) => PROVIDER_ORDER.indexOf(a.provider) - PROVIDER_ORDER.indexOf(b.provider) || a.createdAt - b.createdAt)
  return (
    <div className="settings-editor scroll-y">
      <div className="settings-inner accounts">
        <h1>{t('Аккаунты и подписки')}</h1>
        <p className="muted">
          {t('Подписки и ключи, с которыми работают чаты. Ключи хранятся зашифрованными ({vault}) и в окно не возвращаются.', { vault: vaultName(os()) })}
        </p>
        <h2>{t('Подключённые')}</h2>
        <div className="acc-list">
          {sorted.map((a) => (
            <AccountCard key={a.id} a={a} />
          ))}
        </div>
        <h2>{t('Добавить')}</h2>
        <div className="acc-grid">
          {PROVIDER_ORDER.map((k) => (
            <AddProvider key={k} kind={k} />
          ))}
        </div>
        {accountsSections().map((d) => (
          <div key={d.id} className="acc-module-section">
            <h2 id={d.id}>{d.title()}</h2>
            <d.Component />
          </div>
        ))}
        <h2 id="git-servers">{t('Git-серверы')}</h2>
        <ServersSection />
        <h2>{t('Сеть')}</h2>
        <NetworkSection />
      </div>
    </div>
  )
}

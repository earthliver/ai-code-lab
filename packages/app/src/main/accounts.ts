import { randomBytes } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { join, resolve, sep } from 'node:path'
import {
  ACCOUNT_ID_RE,
  KIMI_DEFAULT_ENDPOINT,
  KIMI_ENDPOINTS,
  MAIN_CLAUDE_ID,
  PROVIDERS,
  apiKeyProblem,
  authOf,
  normalizeLocalEndpoint,
  type AccountIdentity,
  type AccountInfo,
  type AccountInput,
  type AccountPatch,
} from '@efpat/shared/accounts'
import { keyHint } from '@efpat/shared'
import { t } from '@efpat/shared/i18n'
import { readJson, writeJsonAtomic } from './jsonFile'
import { vaultOwner } from '@efpat/shared/secretStore'

/** Шифрование секретов: в приложении — safeStorage (DPAPI текущего пользователя Windows). */
export interface SecretCipher {
  available(): boolean
  encrypt(plain: string): string
  decrypt(sealed: string): string
}

type StoredAccount = Omit<AccountInfo, 'hasKey'>

interface AccountsFile {
  version: 1
  accounts: StoredAccount[]
}

interface SecretsFile {
  version: 1
  items: Record<string, string>
}

const fail = (code: string, message: string) => Object.assign(new Error(message), { code })
// подпись основного входа хранится по-русски (так в уже созданных accounts.json), показывается на языке интерфейса
const MAIN_LABEL = 'Claude — основной вход' // i18n-ignore

/**
 * Аккаунты (`accounts.json`) и их секреты (`secrets.json`, каждое значение зашифровано safeStorage).
 * Ключ наружу не уходит: окну — только подсказка `sk-ant…1234`, движку — по запросу через main.
 * Без шифрования (safeStorage недоступен) ключ не сохраняется вовсе.
 */

/** Адрес Kimi Code — только один из известных (международный, китайский); пусто — международный. */
function kimiEndpoint(url: string | undefined): string {
  if (!url) return KIMI_DEFAULT_ENDPOINT
  if (!(KIMI_ENDPOINTS as readonly string[]).includes(url)) throw fail('BAD_REQUEST', t('Адрес Kimi Code — {list}', { list: KIMI_ENDPOINTS.join(', ') }))
  return url
}

export class AccountStore extends EventEmitter<{ changed: [AccountInfo[]] }> {
  private accounts: StoredAccount[]
  private secrets: Record<string, string>
  private readonly file: string
  private readonly secretsFile: string

  constructor(
    configDir: string,
    private readonly homesDir: string,
    private readonly cipher: SecretCipher,
  ) {
    super()
    this.file = join(configDir, 'accounts.json')
    this.secretsFile = join(configDir, 'secrets.json')
    const raw = readJson(this.file) as Partial<AccountsFile> | undefined
    this.accounts = Array.isArray(raw?.accounts) ? raw.accounts.filter((a) => a && typeof a.id === 'string' && a.provider in PROVIDERS) : []
    const sec = readJson(this.secretsFile) as Partial<SecretsFile> | undefined
    this.secrets = sec?.items && typeof sec.items === 'object' ? { ...sec.items } : {}
    // основной вход Claude Code — всегда первым
    if (!this.accounts.some((a) => a.id === MAIN_CLAUDE_ID)) {
      this.accounts.unshift({ id: MAIN_CLAUDE_ID, provider: 'claude-subscription', label: MAIN_LABEL, builtin: true, createdAt: Date.now() })
      this.save()
    }
  }

  private save(): void {
    writeJsonAtomic(this.file, { version: 1, accounts: this.accounts } satisfies AccountsFile)
    this.emit('changed', this.list())
  }

  private saveSecrets(): void {
    writeJsonAtomic(this.secretsFile, { version: 1, items: this.secrets } satisfies SecretsFile)
  }

  private view(a: StoredAccount): AccountInfo {
    // подпись по умолчанию сохранена на языке, на котором аккаунт добавили («Локальная модель»): если она
    // совпадает с ключом словаря — показываем на языке окна; своё название пользователя остаётся как есть
    const label = a.builtin && a.label === MAIN_LABEL ? t('Claude — основной вход') : t(a.label)
    return { ...a, label, hasKey: !!this.secrets[a.id] }
  }

  list(): AccountInfo[] {
    return this.accounts.map((a) => this.view(a))
  }

  get(id: string): AccountInfo | undefined {
    const a = this.accounts.find((x) => x.id === id)
    return a && this.view(a)
  }

  private must(id: string): StoredAccount {
    const a = this.accounts.find((x) => x.id === id)
    if (!a) throw fail('NOT_FOUND', t('Аккаунт не найден'))
    return a
  }

  /** Изолированная папка аккаунта (доп. Claude, Grok): вход и кеши CLI этого аккаунта. */
  homeOf(id: string): string {
    if (!ACCOUNT_ID_RE.test(id) || id === MAIN_CLAUDE_ID) throw fail('BAD_REQUEST', t('У этого аккаунта нет своей папки'))
    const home = resolve(this.homesDir, id)
    if (!home.startsWith(resolve(this.homesDir) + sep)) throw fail('BAD_REQUEST', t('Недопустимая папка аккаунта'))
    return home
  }

  add(input: AccountInput): AccountInfo {
    const spec = PROVIDERS[input.provider]
    if (!spec || !spec.addable) throw fail('BAD_REQUEST', t('Этот провайдер нельзя добавить'))
    if (spec.unavailable) throw fail('UNAVAILABLE', spec.unavailable)
    if (spec.single && this.accounts.some((a) => a.provider === input.provider)) throw fail('EXISTS', t('Аккаунт «{title}» уже добавлен', { title: spec.title }))
    const slug = input.provider.replace(/[^a-z0-9]+/g, '-')
    const id = `${slug}-${randomBytes(4).toString('hex')}`
    const same = this.accounts.filter((a) => a.provider === input.provider).length
    const a: StoredAccount = {
      id,
      provider: input.provider,
      label: input.label?.trim().slice(0, 80) || (same ? `${spec.title} ${same + 1}` : spec.title),
      createdAt: Date.now(),
    }
    const auth = authOf(a)
    if (auth === 'claude-login' || auth === 'grok-login') a.isolated = true
    if (input.provider === 'local-openai') {
      const ep = normalizeLocalEndpoint(input.baseUrl ?? '')
      if ('error' in ep) throw fail('BAD_REQUEST', ep.error)
      a.baseUrl = ep.url
    }
    if (input.provider === 'kimi-code') a.baseUrl = kimiEndpoint(input.baseUrl)
    if (input.model) a.model = input.model.trim().slice(0, 120)
    if (input.provider === 'anthropic-api') a.agentMode = !!input.agentMode
    this.accounts.push(a)
    this.save()
    return this.view(a)
  }

  update(id: string, patch: AccountPatch): AccountInfo {
    const a = this.must(id)
    if (patch.label !== undefined) a.label = patch.label.trim().slice(0, 80) || a.label
    if (patch.model !== undefined) a.model = patch.model.trim().slice(0, 120) || undefined
    if (patch.agentMode !== undefined && a.provider === 'anthropic-api') a.agentMode = patch.agentMode
    if (patch.baseUrl !== undefined && a.provider === 'kimi-code') {
      const url = kimiEndpoint(patch.baseUrl)
      if (url !== a.baseUrl) {
        a.baseUrl = url
        a.check = undefined
      }
    }
    if (patch.baseUrl !== undefined && a.provider === 'local-openai') {
      const ep = normalizeLocalEndpoint(patch.baseUrl)
      if ('error' in ep) throw fail('BAD_REQUEST', ep.error)
      if (ep.url !== a.baseUrl) {
        a.baseUrl = ep.url
        a.models = undefined
        a.check = undefined
      }
    }
    this.save()
    return this.view(a)
  }

  /** Удалить аккаунт и его секрет. Возвращает изолированную папку, которую вызывающий удалит сам. */
  remove(id: string): { home?: string } {
    const a = this.must(id)
    if (a.builtin) throw fail('BAD_REQUEST', t('Основной вход Claude Code не удаляется'))
    this.accounts = this.accounts.filter((x) => x.id !== id)
    if (this.secrets[id]) {
      delete this.secrets[id]
      this.saveSecrets()
    }
    this.save()
    return a.isolated ? { home: this.homeOf(id) } : {}
  }

  setKey(id: string, key: string): AccountInfo {
    const a = this.must(id)
    const auth = authOf(a)
    if (auth !== 'api-key' && auth !== 'endpoint') throw fail('BAD_REQUEST', t('У этого аккаунта нет ключа API'))
    const k = key.trim()
    if (!k) {
      delete this.secrets[id]
      a.keyHint = undefined
    } else {
      const problem = apiKeyProblem(k)
      if (problem) throw fail('BAD_REQUEST', problem)
      if (!this.cipher.available()) throw fail('NO_ENCRYPTION', t('Шифрование {vault} недоступно — ключ не сохранён', { vault: vaultOwner(process.platform) }))
      this.secrets[id] = this.cipher.encrypt(k)
      a.keyHint = keyHint(k)
    }
    // новый ключ — прошлая проверка больше ничего не значит
    a.check = undefined
    this.saveSecrets()
    this.save()
    return this.view(a)
  }

  /** Ключ аккаунта (только для движка и проверок в main; в окно не уходит). */
  secret(id: string): string | null {
    const sealed = this.secrets[id]
    if (!sealed) return null
    try {
      return this.cipher.decrypt(sealed)
    } catch {
      throw fail('SECRET_UNREADABLE', t('Ключ не расшифровывается (другой пользователь Windows?) — введите его заново'))
    }
  }

  recordCheck(id: string, r: { ok: boolean; message: string; identity?: AccountIdentity; models?: string[]; signedIn?: boolean }): AccountInfo {
    const a = this.must(id)
    a.check = { at: Date.now(), ok: r.ok, message: r.message.slice(0, 500) }
    if (r.identity) a.identity = r.identity
    if (r.models) {
      a.models = r.models.slice(0, 200)
      if (a.provider === 'local-openai' && (!a.model || !a.models.includes(a.model))) a.model = a.models[0]
    }
    if (r.signedIn !== undefined) {
      a.signedIn = r.signedIn
      if (!r.signedIn) a.identity = undefined
    }
    this.save()
    return this.view(a)
  }
}

/**
 * Подключения к внешним Git-серверам (GitLab, GitHub) в `config\git-servers.json`. Токен — под safeStorage
 * (DPAPI текущего пользователя), как ключи аккаунтов; без шифрования Windows не сохраняется вовсе. Окну — только
 * подсказка токена, пользователь, права и итог проверки; токен читает лишь `ForgeService` в main.
 */
import { EventEmitter } from 'node:events'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { keyHint } from '@efpat/shared'
import type { ForgeConnectionInfo, ForgeKind } from '@efpat/shared/forge'
import { t } from '@efpat/shared/i18n'
import type { SecretCipher } from './accounts'
import { readJson, writeJsonAtomic } from './jsonFile'

export interface StoredForge extends Omit<ForgeConnectionInfo, 'hint'> {
  graphqlUrl?: string
  sealed?: string
  hint?: string
}

interface ForgeFile {
  version: 1
  connections: StoredForge[]
}

const fail = (code: string, message: string) => Object.assign(new Error(message), { code })

export class ForgeStore extends EventEmitter<{ changed: [ForgeConnectionInfo[]] }> {
  private data: ForgeFile
  private readonly file: string

  constructor(
    configDir: string,
    private readonly cipher: SecretCipher,
  ) {
    super()
    this.file = join(configDir, 'git-servers.json')
    const raw = readJson(this.file) as Partial<ForgeFile> | undefined
    this.data = { version: 1, connections: Array.isArray(raw?.connections) ? raw.connections.filter((c) => c && typeof c.id === 'string' && (c.kind === 'gitlab' || c.kind === 'github')) : [] }
  }

  private save(): void {
    writeJsonAtomic(this.file, this.data)
    this.emit('changed', this.list())
  }

  private view(c: StoredForge): ForgeConnectionInfo {
    const { sealed: _s, graphqlUrl: _g, ...rest } = c
    return { ...rest, hint: c.hint ?? '' }
  }

  list(): ForgeConnectionInfo[] {
    return this.data.connections.map((c) => this.view(c))
  }

  get(id: string): StoredForge | undefined {
    return this.data.connections.find((c) => c.id === id)
  }

  /** Подключение того же вида с тем же адресом (повторное «Подключить» заменяет токен, а не плодит копию). */
  find(kind: ForgeKind, baseUrl: string): StoredForge | undefined {
    const b = baseUrl.toLowerCase()
    return this.data.connections.find((c) => c.kind === kind && c.baseUrl.toLowerCase() === b)
  }

  /** Подключение, к которому относится хост удалённого: веб-хост или ssh-хост сервера (без порта). */
  matchHost(host: string): StoredForge | undefined {
    const h = host.toLowerCase()
    return this.data.connections.find((c) => c.webHost === h || c.sshHosts.includes(h))
  }

  token(id: string): string {
    const sealed = this.get(id)?.sealed
    if (!sealed) throw fail('CREDENTIAL_REQUIRED', t('У подключения нет токена — подключите сервер заново в «Аккаунтах»'))
    try {
      return this.cipher.decrypt(sealed)
    } catch {
      throw fail('SECRET_UNREADABLE', t('Токен не расшифровывается (другой пользователь Windows?) — введите его заново'))
    }
  }

  newId(kind: ForgeKind): string {
    return `${kind}-${randomBytes(4).toString('hex')}`
  }

  /** Сохранить проверенное подключение. token — новый (зашифруется), иначе прежний остаётся. */
  put(c: Omit<StoredForge, 'sealed' | 'hint'>, token?: string): ForgeConnectionInfo {
    const prev = this.get(c.id)
    let sealed = prev?.sealed
    let hint = prev?.hint
    if (token !== undefined) {
      if (!this.cipher.available()) throw fail('NO_ENCRYPTION', t('Шифрование Windows недоступно — токен не может быть сохранён'))
      sealed = this.cipher.encrypt(token.trim())
      hint = keyHint(token)
    }
    const next: StoredForge = { ...c, ...(sealed ? { sealed } : {}), ...(hint ? { hint } : {}) }
    this.data.connections = prev ? this.data.connections.map((x) => (x.id === c.id ? next : x)) : [...this.data.connections, next]
    this.save()
    return this.view(next)
  }

  /** Итог проверки существующего подключения (без смены токена). */
  record(id: string, patch: Partial<Omit<StoredForge, 'id' | 'kind' | 'sealed' | 'hint'>>): ForgeConnectionInfo | undefined {
    const c = this.get(id)
    if (!c) return undefined
    const next = { ...c, ...patch }
    this.data.connections = this.data.connections.map((x) => (x.id === id ? next : x))
    this.save()
    return this.view(next)
  }

  remove(id: string): void {
    const before = this.data.connections.length
    this.data.connections = this.data.connections.filter((c) => c.id !== id)
    if (this.data.connections.length !== before) this.save()
  }
}

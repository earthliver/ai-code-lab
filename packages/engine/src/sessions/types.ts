import type { AccountIdentity, AccountInfo } from '@efpat/shared/accounts'
import type { InteractionResponse, PermissionModeId, UserTurnInput } from '@efpat/shared/agent'

/** Сессия любого провайдера в SessionManager: процесс CLI (Claude, Codex) или чат по API. */
export interface ProviderSession {
  readonly running: boolean
  /** процесс занят и без хода пользователя (свой ход CLI, фоновые задачи); нет поля — смотрим running */
  readonly busy?: boolean
  start(): void
  send(input: UserTurnInput): string
  interrupt(): Promise<void>
  respond(requestId: string, response: InteractionResponse): void
  setMode(mode: PermissionModeId): Promise<void>
  setModel(model: string): Promise<void>
  close(): void
}

export interface CheckRecord {
  ok: boolean
  message: string
  identity?: AccountIdentity
  models?: string[]
  signedIn?: boolean
}

/**
 * Доступ движка к аккаунтам: всё хранит main (секреты — под safeStorage), движок спрашивает по RPC.
 * Ключ попадает в память движка при открытии сессии и живёт, пока открыта вкладка; на диск и в
 * журналы движок его не пишет.
 */
export interface AccountAccess {
  get(id: string): Promise<AccountInfo | null>
  secret(id: string): Promise<string | null>
  home(id: string): Promise<string>
  record(id: string, r: CheckRecord): Promise<void>
}

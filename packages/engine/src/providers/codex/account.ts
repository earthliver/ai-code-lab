import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AccountIdentity } from '@efpat/shared/accounts'
import { t } from '@efpat/shared/i18n'
import { buildChildEnv } from '../../proc/env'
import type { EngineContext } from '../../context'
import type { CheckRecord } from '../../sessions/types'
import { describe } from '../../accounts/logins'
import { startCodex } from './rpc'

/** Ответ `account/read` (протокол Codex, v2/GetAccountResponse). */
export interface CodexAccountResponse {
  account: { type: 'chatgpt'; email: string | null; planType: string; workspaceName?: string | null } | { type: string } | null
  requiresOpenaiAuth: boolean
}

/** Ответ `model/list` (v2/ModelListResponse) — нужное нам. */
export interface CodexModelList {
  data: Array<{ id: string; displayName?: string; hidden?: boolean; isDefault?: boolean; defaultReasoningEffort?: string }>
}

/** Итог проверки по `account/read`: кто вошёл. Годится любой вход Codex — ChatGPT любого плана или ключ OpenAI. */
export function codexVerdict(r: CodexAccountResponse, models: string[] = []): CheckRecord {
  const a = r.account
  if (!a) return { ok: false, signedIn: false, message: t('Codex не вошёл: выполните «codex login» в терминале и нажмите «Проверить»') }
  if (a.type !== 'chatgpt' || !('planType' in a))
    return { ok: true, signedIn: true, message: t('Codex: вход {type}', { type: a.type }), ...(models.length ? { models } : {}) }
  const identity: AccountIdentity = { ...(a.email ? { email: a.email } : {}), ...(a.workspaceName ? { organization: a.workspaceName } : {}), plan: a.planType }
  return { ok: true, signedIn: true, identity, message: describe(identity), ...(models.length ? { models } : {}) }
}

/** Модели для выбора: видимые, модель по умолчанию — первой. */
export function codexModelIds(list: CodexModelList): string[] {
  const shown = list.data.filter((m) => !m.hidden)
  return [...shown.filter((m) => m.isDefault), ...shown.filter((m) => !m.isDefault)].map((m) => m.id)
}

/**
 * «Проверить» у аккаунта Codex: обычный вход пользователя (~/.codex — так решил пользователь 20.11.2026), без своей
 * папки. Codex сам хранит и обновляет вход; приложение его не читает и не меняет — только спрашивает `account/read`.
 */
export async function checkCodex(ctx: EngineContext): Promise<CheckRecord> {
  if (!ctx.codexExe) return { ok: false, message: t('Codex CLI не найден. Установите его («npm i -g @openai/codex»), войдите («codex login») и нажмите «Проверить»') }
  const cwd = join(tmpdir(), 'efpat-codex-check')
  mkdirSync(cwd, { recursive: true })
  const { rpc } = await startCodex({ exe: ctx.codexExe, cwd, env: buildChildEnv({ kind: 'codex', proxy: ctx.proxy }), appVersion: ctx.appVersion })
  try {
    let account: CodexAccountResponse
    try {
      account = await rpc.call<CodexAccountResponse>('account/read', { refreshToken: false })
    } catch (e) {
      // напр. «workspace routing discovery failed» — ChatGPT недоступен напрямую, нужен прокси
      return { ok: false, message: t('Codex не связался с ChatGPT: {error}. Проверьте сеть и прокси («Проверить сеть» на этой вкладке)', { error: (e as Error).message }) }
    }
    const models = account.account ? await rpc.call<CodexModelList>('model/list', {}).then(codexModelIds, () => []) : []
    return codexVerdict(account, models)
  } finally {
    rpc.close()
  }
}

import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PROVIDERS, isLocalEndpoint, kimiEndpointOf, normalizeLocalEndpoint, type AccountInfo } from '@efpat/shared/accounts'
import { redactSecrets } from '@efpat/shared'
import { t } from '@efpat/shared/i18n'
import { buildChildEnv } from '../proc/env'
import type { EngineContext } from '../context'
import type { AccountAccess, CheckRecord } from '../sessions/types'
import { claudeAccountInfo } from '../providers/claude/account'
import { checkAnthropicKey } from '../providers/chat/anthropic'
import { OPENAI_BASE_URL, checkOpenAiCompatible } from '../providers/chat/openai'
import { grokInspect, writeGrokConfig } from '../providers/grok/backend'
import { grokEnv, grokIdentity } from '../providers/grok/protocol'
import { checkCodex } from '../providers/codex/account'
import { oneShotText } from '../providers/claude/oneshot'
import { KIMI_CHECK_MODEL, kimiRouteEnv } from '../providers/claude/kimi'
import { describe, macExtraClaudeProblem } from './logins'

/** «Проверить» у аккаунта: вход/ключ работает, кто это, какие модели доступны. Итог записывается в main. */
export async function checkAccount(ctx: EngineContext, accounts: AccountAccess, id: string): Promise<CheckRecord> {
  const a = await accounts.get(id)
  if (!a) throw Object.assign(new Error(t('Аккаунт не найден')), { code: 'NOT_FOUND' })
  let r: CheckRecord
  try {
    r = await runCheck(ctx, accounts, a)
  } catch (e) {
    r = { ok: false, message: (e as Error).message }
  }
  await accounts.record(id, r)
  return r
}

async function runCheck(ctx: EngineContext, accounts: AccountAccess, a: AccountInfo): Promise<CheckRecord> {
  const spec = PROVIDERS[a.provider]
  if (spec.unavailable) return { ok: false, message: spec.unavailable }
  switch (a.provider) {
    case 'claude-subscription': {
      if (a.builtin) {
        const info = await claudeAccountInfo(ctx)
        if (!info.identity.email) return { ok: false, message: t('Claude Code не вошёл: выполните вход в Claude Code (claude) и повторите'), signedIn: false }
        return { ok: true, message: describe(info.identity), identity: info.identity, signedIn: true }
      }
      const mac = macExtraClaudeProblem()
      if (mac) return { ok: false, message: mac, signedIn: false }
      const home = await accounts.home(a.id)
      if (!existsSync(join(home, '.credentials.json'))) return { ok: false, message: t('Нужно войти: нажмите «Войти»'), signedIn: false }
      const info = await claudeAccountInfo(ctx, { configDir: home })
      return { ok: true, message: describe(info.identity), identity: info.identity, signedIn: true }
    }
    case 'anthropic-api': {
      const key = await accounts.secret(a.id)
      if (!key) return { ok: false, message: t('Не задан ключ API') }
      return checkAnthropicKey(key, ctx.fetch)
    }
    case 'openai-api': {
      const key = await accounts.secret(a.id)
      if (!key) return { ok: false, message: t('Не задан ключ API') }
      return checkOpenAiCompatible(OPENAI_BASE_URL, key, 'OpenAI API', ctx.fetch)
    }
    case 'local-openai': {
      const ep = normalizeLocalEndpoint(a.baseUrl ?? '')
      if ('error' in ep) return { ok: false, message: ep.error }
      const key = await accounts.secret(a.id)
      // своя машина и частная сеть — напрямую, облачный сервис — через прокси, как остальные модели
      return checkOpenAiCompatible(ep.url, key ?? undefined, a.label, isLocalEndpoint(ep.url) ? ctx.directFetch : ctx.fetch)
    }
    case 'grok-subscription': {
      if (!ctx.grokExe) return { ok: false, message: (process.platform === 'win32' ? t('Grok Build не установлен (нет grok.exe в ~\\.grok\\bin)') : t('Grok Build не установлен (нет ~/.grok/bin/grok)')) }
      const home = await accounts.home(a.id)
      const auth = join(home, 'auth.json')
      if (!existsSync(auth)) return { ok: false, message: t('Нужно войти: нажмите «Войти»'), signedIn: false }
      const who = grokIdentity(readFileSync(auth, 'utf8')) ?? {}
      writeGrokConfig(home)
      const work = join(home, 'work')
      mkdirSync(work, { recursive: true })
      const problems = await grokInspect(ctx.grokExe, home, work, grokEnv(buildChildEnv({ kind: 'grok', proxy: ctx.proxy, home }), home))
      if (problems.length) return { ok: false, message: t('Окружение Grok не изолировано: {problems}', { problems: problems.join('; ') }), identity: who, signedIn: true }
      return { ok: true, message: t('{who} · изоляция проверена (без инструментов и MCP)', { who: describe(who) }), identity: who, signedIn: true }
    }
    case 'codex-chatgpt':
      return checkCodex(ctx)
    case 'kimi-code': {
      // ключ Kimi Code разрешено использовать только в Claude Code и подобных инструментах — проверяем самим Claude Code
      const key = await accounts.secret(a.id)
      if (!key) return { ok: false, message: t('Не задан ключ API') }
      try {
        const text = await oneShotText(ctx, {
          prompt: 'Reply with the single word: ok',
          system: 'You are a connectivity check. Reply with one word.',
          cwd: tmpdir(),
          model: KIMI_CHECK_MODEL,
          apiKey: key,
          routeEnv: kimiRouteEnv(kimiEndpointOf(a), KIMI_CHECK_MODEL),
          timeoutMs: 60_000,
        })
        return { ok: true, message: t('Kimi Code ответил через Claude Code ({endpoint}): «{text}»', { endpoint: new URL(kimiEndpointOf(a)).host, text: text.slice(0, 40) }) }
      } catch (e) {
        return { ok: false, message: t('Kimi Code не ответил: {error}', { error: redactSecrets((e as Error).message).slice(0, 300) }) }
      }
    }
    default:
      return { ok: false, message: t('Проверка для этого провайдера пока не поддерживается') }
  }
}

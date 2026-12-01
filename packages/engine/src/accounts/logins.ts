import type { ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { AccountIdentity, LoginState } from '@efpat/shared/accounts'
import type { ProviderKind } from '@efpat/shared/agent'
import { redactSecrets } from '@efpat/shared'
import { t } from '@efpat/shared/i18n'
import { buildChildEnv } from '../proc/env'
import { killTree, spawnHidden } from '../proc/spawn'
import type { EngineContext } from '../context'
import type { AccountAccess } from '../sessions/types'
import { claudeAccountInfo } from '../providers/claude/account'
import { grokEnv, grokIdentity } from '../providers/grok/protocol'

/**
 * Дополнительный вход Claude в macOS. Claude Code хранит вход в Связке ключей, а не в `.credentials.json` папки
 * аккаунта, на котором держится проверка входа. Пока это не перенесено и не проверено на тестовой учётке, вход не
 * начинаем: иначе он смешался бы с основным входом в Связке ключей.
 */
export function macExtraClaudeProblem(platform: NodeJS.Platform = process.platform): string | null {
  return platform === 'darwin' ? t('Дополнительный вход Claude в macOS пока недоступен: Claude Code хранит вход в Связке ключей, а отдельные входы для неё ещё не проверены. Основной вход Claude Code работает.') : null
}

const LOGIN_TTL_MS = 15 * 60_000
const CLAUDE_URL_RE = /https:\/\/\S+\/oauth\/authorize\?\S+/
const CLAUDE_PROMPT_RE = /Paste code here/g
const CLAUDE_CODE_RE = /^[A-Za-z0-9_\-.~#]{10,1024}$/
const GROK_URL_RE = /https:\/\/[^\s"'<>]*device[^\s"'<>]*/
const GROK_CODE_RE = /^\s*([A-Z0-9]{4}-[A-Z0-9]{4})\s*$/m

interface Entry {
  state: LoginState
  proc: ChildProcess | null
  timer: NodeJS.Timeout | null
  output: string
  prompts: number
}

/**
 * Входы в изолированных папках (доп. аккаунт Claude, Grok): CLI сам делает вход, приложение показывает
 * ссылку (и код устройства у Grok), а у Claude принимает код со страницы Anthropic.
 * Файлы входа живут только в папке аккаунта; ~/.claude и ~/.grok не трогаются никогда.
 */
export class LoginManager {
  private entries = new Map<string, Entry>()

  constructor(
    private readonly ctx: EngineContext,
    private readonly accounts: AccountAccess,
    private readonly onUpdate: (s: LoginState) => void,
  ) {}

  state(accountId: string): LoginState | null {
    return this.entries.get(accountId)?.state ?? null
  }

  private update(e: Entry, patch: Partial<LoginState>): void {
    e.state = { ...e.state, ...patch }
    this.onUpdate(e.state)
  }

  cancel(accountId: string): void {
    const e = this.entries.get(accountId)
    if (!e) return
    if (e.timer) clearTimeout(e.timer)
    if (e.proc?.pid && e.proc.exitCode === null) void killTree(e.proc.pid)
    if (e.state.state === 'waiting' || e.state.state === 'starting' || e.state.state === 'checking') this.update(e, { state: 'cancelled' })
    this.entries.delete(accountId)
  }

  cancelAll(): void {
    for (const id of [...this.entries.keys()]) this.cancel(id)
  }

  async start(accountId: string): Promise<LoginState> {
    const a = await this.accounts.get(accountId)
    if (!a) throw Object.assign(new Error(t('Аккаунт не найден')), { code: 'NOT_FOUND' })
    if (!a.isolated) throw Object.assign(new Error(t('У этого аккаунта нет отдельного входа')), { code: 'BAD_REQUEST' })
    this.cancel(accountId)
    const home = await this.accounts.home(accountId)
    mkdirSync(home, { recursive: true })
    if (a.provider === 'claude-subscription') {
      const mac = macExtraClaudeProblem()
      if (mac) throw Object.assign(new Error(mac), { code: 'UNSUPPORTED' })
      return this.startClaude(accountId, home)
    }
    if (a.provider === 'grok-subscription') return this.startGrok(accountId, home)
    throw Object.assign(new Error(t('Вход для этого провайдера не поддерживается')), { code: 'BAD_REQUEST' })
  }

  private spawnLogin(accountId: string, provider: ProviderKind, command: string, args: string[], env: Record<string, string>, cwd: string): Entry {
    const proc = spawnHidden({ command, args, cwd, env, onStderr: () => undefined })
    const e: Entry = {
      state: { accountId, provider, state: 'starting', expiresAt: Date.now() + LOGIN_TTL_MS },
      proc,
      timer: null,
      output: '',
      prompts: 0,
    }
    this.entries.set(accountId, e)
    e.timer = setTimeout(() => {
      if (e.state.state !== 'waiting' && e.state.state !== 'starting') return
      this.update(e, { state: 'failed', error: t('Время на вход истекло — начните заново') })
      if (proc.pid) void killTree(proc.pid)
    }, LOGIN_TTL_MS)
    proc.on('error', (err) => this.update(e, { state: 'failed', error: t('Не удалось запустить: {error}', { error: err.message }) }))
    return e
  }

  private startClaude(accountId: string, home: string): Promise<LoginState> {
    const env = buildChildEnv({ kind: 'claude-subscription', proxy: this.ctx.proxy, home, appVersion: this.ctx.appVersion })
    // браузер откроет пользователь кнопкой в окне; CLI ждёт код со страницы Anthropic
    env.BROWSER = join(home, 'no-browser-here.exe')
    const e = this.spawnLogin(accountId, 'claude-subscription', this.ctx.claudeExe, ['auth', 'login', '--claudeai'], env, home)
    return new Promise((resolve) => {
      let announced = false
      const read = (d: Buffer | string) => {
        e.output = (e.output + d.toString()).slice(-20_000)
        const prompts = e.output.match(CLAUDE_PROMPT_RE)?.length ?? 0
        if (e.state.state === 'checking' && prompts > e.prompts)
          this.update(e, { state: 'waiting', error: t('Claude не принял код — скопируйте его со страницы ещё раз (кнопкой Copy)') })
        e.prompts = prompts
        const url = CLAUDE_URL_RE.exec(e.output)?.[0]
        if (!announced && url) {
          announced = true
          this.update(e, { state: 'waiting', url, needsCode: true })
          resolve(e.state)
        }
      }
      e.proc!.stdout?.on('data', read)
      e.proc!.stderr?.on('data', read)
      e.proc!.on('exit', (code) => {
        if (e.timer) clearTimeout(e.timer)
        void (async () => {
          if (e.state.state === 'cancelled' || e.state.state === 'failed') return
          if (code !== 0 || !existsSync(join(home, '.credentials.json'))) {
            const last = redactSecrets(e.output.split(/\r?\n/).map((s) => s.replace(CLAUDE_PROMPT_RE, '').trim()).filter((s) => s && !CLAUDE_URL_RE.test(s)).at(-1) ?? '')
            this.update(e, { state: 'failed', error: last.slice(0, 200) || t('Вход завершился с кодом {code}', { code: String(code) }) })
            return
          }
          this.update(e, { state: 'checking', needsCode: false, error: undefined })
          try {
            const info = await claudeAccountInfo(this.ctx, { configDir: home })
            await this.accounts.record(accountId, { ok: true, message: describe(info.identity), identity: info.identity, signedIn: true })
            this.update(e, { state: 'connected' })
          } catch (err) {
            this.update(e, { state: 'failed', error: (err as Error).message })
          }
        })()
        if (!announced) resolve(e.state)
      })
    })
  }

  /** Код со страницы Anthropic → в ожидающий CLI. */
  submitCode(accountId: string, code: string): LoginState {
    const e = this.entries.get(accountId)
    if (!e || e.state.state !== 'waiting' || !e.proc?.stdin) throw Object.assign(new Error(t('Вход не ждёт кода — начните заново')), { code: 'LOGIN_EXPIRED' })
    const c = code.trim()
    if (!CLAUDE_CODE_RE.test(c)) throw Object.assign(new Error(t('Это не код со страницы Claude: скопируйте его кнопкой Copy')), { code: 'BAD_REQUEST' })
    this.update(e, { state: 'checking', error: undefined })
    e.proc.stdin.write(`${c}\n`)
    return e.state
  }

  private startGrok(accountId: string, home: string): Promise<LoginState> {
    if (!this.ctx.grokExe) return Promise.reject(Object.assign(new Error((process.platform === 'win32' ? t('Grok Build не установлен (нет grok.exe)') : t('Grok Build не установлен (нет ~/.grok/bin/grok)'))), { code: 'CLI_NOT_FOUND' }))
    rmSync(join(home, 'auth.json'), { force: true })
    const env = grokEnv(buildChildEnv({ kind: 'grok', proxy: this.ctx.proxy, home }), home)
    const e = this.spawnLogin(accountId, 'grok-subscription', this.ctx.grokExe, ['login'], env, home)
    return new Promise((resolve) => {
      let announced = false
      const read = (d: Buffer | string) => {
        e.output = (e.output + d.toString()).slice(-20_000)
        const url = GROK_URL_RE.exec(e.output)?.[0]
        const code = GROK_CODE_RE.exec(e.output)?.[1]
        if (!announced && url && code) {
          announced = true
          this.update(e, { state: 'waiting', url, userCode: code })
          resolve(e.state)
        }
      }
      e.proc!.stdout?.on('data', read)
      e.proc!.stderr?.on('data', read)
      e.proc!.on('exit', (code) => {
        if (e.timer) clearTimeout(e.timer)
        void (async () => {
          if (e.state.state === 'cancelled' || e.state.state === 'failed') return
          const authPath = join(home, 'auth.json')
          if (code !== 0 || !existsSync(authPath)) {
            this.update(e, { state: 'failed', error: t('grok login завершился с кодом {code}', { code: String(code) }) })
            return
          }
          const who = grokIdentity(readFileSync(authPath, 'utf8')) ?? {}
          await this.accounts.record(accountId, { ok: true, message: describe(who), identity: who, signedIn: true })
          this.update(e, { state: 'connected' })
        })()
        if (!announced) resolve(e.state)
      })
    })
  }
}

export function describe(id: AccountIdentity): string {
  return [id.email, id.organization, id.plan].filter(Boolean).join(' · ') || t('Вход выполнен')
}

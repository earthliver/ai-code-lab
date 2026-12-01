// Утилита engine: сессии агентов и провайдеры. С main — управляющий RPC по parentPort,
// с окном — RPC и поток событий по MessagePort (порт присылает main при загрузке окна).
import { net, type MessagePortMain } from 'electron'
import { existsSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { RpcPeer, redactSecrets, vpnBlocked, type PortLike } from '@efpat/shared'
import type { AgentEnvelope, InteractionResponse, LimitsSnapshot, OpenSessionRequest, PermissionModeId, UserTurnInput } from '@efpat/shared/agent'
import { PROVIDER_KINDS } from '@efpat/shared/agent'
import { type AccountInfo } from '@efpat/shared/accounts'
import { t } from '@efpat/shared/i18n'
import {
  assertVpn,
  checkAccount,
  findCodexExe,
  killAll,
  LoginManager,
  oneShotText,
  SessionManager,
  shells,
  UsageClient,
  type AccountAccess,
  type CheckRecord,
  type EngineContext,
} from '@efpat/engine'
import { parentPortLike } from '../utility-port'

const log = (level: string, msg: string) => {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, src: 'engine', msg: redactSecrets(msg) })
  if (level === 'debug') return
  ;(level === 'error' || level === 'warn' ? console.error : console.log)(line)
}

const claudeConfigDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
const WIN = process.platform === 'win32'
const grokExe = process.env.EFPAT_GROK_EXE || join(homedir(), '.grok', 'bin', WIN ? 'grok.exe' : 'grok')
const ctx: EngineContext = {
  claudeExe: process.env.EFPAT_CLAUDE_EXE ?? (WIN ? 'claude.exe' : 'claude'),
  proxy: { url: process.env.EFPAT_PROXY_URL || null, noProxy: process.env.EFPAT_NO_PROXY ?? '' },
  appVersion: process.env.EFPAT_APP_VERSION ?? 'dev',
  fetch: ((input: string | URL | Request, init?: RequestInit) => net.fetch(input as string, init)) as typeof fetch,
  // fetch Node без NODE_USE_ENV_PROXY прокси не читает — это и нужно для локальных моделей в сети компании
  directFetch: globalThis.fetch.bind(globalThis),
  grokExe: existsSync(grokExe) ? grokExe : null,
  // Codex CLI — глобальный npm пользователя; вход — его обычный ~/.codex (решение пользователя 20.11.2026)
  codexExe: findCodexExe(),
  transcriptsDir: process.env.EFPAT_TRANSCRIPTS_DIR || join(tmpdir(), 'efpat-transcripts'),
  claudeConfigDir,
  log: (level, msg) => log(level, msg),
  // «Работать только при подключённом VPN»: до первого сообщения main — не требуется
  vpn: { required: false, up: true },
  // доверена ли рабочая папка (F3): грузить ли из неё настройки проекта Claude Code
  trustCheck: (cwd) => control.call<boolean>('trust.check', { path: cwd }),
}

// аккаунты и ключи хранит main (safeStorage) — движок спрашивает по управляющему каналу
let control: RpcPeer
const accounts: AccountAccess = {
  get: (id) => control.call<AccountInfo | null>('account.get', { id }),
  secret: (id) => control.call<string | null>('account.secret', { id }),
  home: (id) => control.call<string>('account.home', { id }),
  record: (id, r: CheckRecord) => control.call<void>('account.record', { id, ...r }),
}

const sessions = new SessionManager(ctx, accounts)
const logins = new LoginManager(ctx, accounts, (s) => broadcast('login.updated', s))
const usage = new UsageClient(claudeConfigDir, ctx.fetch, (m) => log('warn', m))
const peers = new Set<RpcPeer>()
let limits: LimitsSnapshot | null = null

function broadcast(name: string, payload: unknown): void {
  for (const p of peers) p.emit(name, payload)
}

/** Свежие лимиты: из потока (по ходу чата) или из /api/oauth/usage (раз в минуту, пока окно открыто). */
function mergeLimits(snap: LimitsSnapshot): void {
  limits = limits && snap.source === 'stream' ? { ...limits, ...snap, perModel: limits.perModel, overage: limits.overage } : snap
  broadcast('limits.updated', limits)
}

sessions.onEnvelope((env: AgentEnvelope) => {
  // общие лимиты (строка состояния) — основного входа Claude; у Codex и доп. аккаунтов свои, они живут в их чате
  if (env.event.type === 'limits.updated' && env.event.snapshot.source !== 'codex' && !env.event.snapshot.accountId) mergeLimits(env.event.snapshot)
  broadcast('agent.event', env)
})

async function pollLimits(force = false): Promise<void> {
  // лимиты 5ч/7д — подписки Claude Code (основной вход)
  if (!peers.size && !force) return
  const snap = await usage.get(force)
  if (snap && snap !== limits) mergeLimits(snap)
}
setInterval(() => void pollLimits(), 60_000).unref?.()

const OpenSchema = z.object({
  chatId: z.string().min(1).max(100),
  provider: z.enum(PROVIDER_KINDS),
  accountId: z.string().optional(),
  cwd: z.string().min(1),
  model: z.string().optional(),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
  mode: z.enum(['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions']).optional(),
  surface: z.enum(['chat', 'agent']).optional(),
  replayHistory: z.boolean().optional(),
  appendPrompt: z.string().max(20_000).optional(),
  origin: z
    .union([
      z.object({ type: z.literal('new') }),
      z.object({ type: z.literal('resume'), nativeId: z.string() }),
      z.object({ type: z.literal('fork'), nativeId: z.string(), atMessageId: z.string().optional() }),
    ])
    .optional(),
})
const SendSchema = z.object({
  chatId: z.string(),
  input: z.object({
    text: z.string().max(2_000_000),
    images: z.array(z.object({ mediaType: z.string(), data: z.string() })).max(20).optional(),
  }),
})

const RetrustSchema = z.object({ path: z.string().min(1).max(1000) })

const BangSchema = z.object({
  chatId: z.string().min(1).max(200),
  command: z.string().trim().min(1).max(8000),
  shell: z.enum(['powershell', 'pwsh', 'cmd', 'gitbash']).optional(),
})

const RewindSchema = z.object({ chatId: z.string().min(1).max(200), messageId: z.string().min(1).max(100), dryRun: z.boolean() })

const OneShotSchema = z.object({
  prompt: z.string().min(1).max(200_000),
  system: z.string().min(1).max(20_000),
  cwd: z.string().min(1).max(1000),
  model: z.string().max(100).optional(),
  effort: z.enum(['low', 'medium', 'high']).optional(),
  /** аккаунт Claude API (сборка для коллег): без него — вход Claude Code пользователя */
  accountId: z.string().min(1).max(100).optional(),
})

/** ✨ и подобное: по ключу Claude API из аккаунта или под входом Claude Code. */
async function oneShot(p: unknown): Promise<string> {
  assertVpn(ctx)
  const { accountId, ...o } = OneShotSchema.parse(p)
  if (!accountId) return oneShotText(ctx, o)
  const a = await accounts.get(accountId)
  if (a?.provider !== 'anthropic-api') throw Object.assign(new Error(t('Для этого нужен аккаунт Claude API')), { code: 'NO_ACCOUNT' })
  const apiKey = await accounts.secret(accountId)
  if (!apiKey) throw Object.assign(new Error(t('У аккаунта «{label}» нет ключа', { label: a.label })), { code: 'NO_ACCOUNT' })
  return oneShotText(ctx, { ...o, apiKey })
}

const Id = z.object({ id: z.string().min(1).max(100) })
const LoginCode = z.object({ id: z.string().min(1).max(100), code: z.string().min(1).max(2000) })

function windowHandlers() {
  return {
    'agent.open': (p: unknown) => sessions.open(OpenSchema.parse(p) as OpenSessionRequest),
    'agent.send': (p: unknown) => {
      const r = SendSchema.parse(p)
      return sessions.send(r.chatId, r.input as UserTurnInput)
    },
    // команда «!» из поля ввода: выполнить в папке чата, вывод — агенту со следующим сообщением
    'agent.bash': (p: unknown) => {
      const r = BangSchema.parse(p)
      return sessions.bang(r.chatId, r.command, r.shell)
    },
    // консоли для кнопки ▶ у блока кода: что найдено на машине (без путей — окну они не нужны)
    'agent.shells': () => shells().map((s) => ({ id: s.id, label: s.label })),
    'agent.interrupt': (p: { chatId: string }) => sessions.interrupt(String(p.chatId)),
    // откат файлов к состоянию до сообщения пользователя (чекпойнты Claude Code): dryRun — предпросмотр
    'agent.rewindFiles': (p: unknown) => {
      const r = RewindSchema.parse(p)
      return sessions.rewindFiles(r.chatId, r.messageId, r.dryRun)
    },
    // папку отметили доверенной (main спросил окном Windows): агенты в ней перезапускаются с продолжением
    'agent.retrust': (p: unknown) => sessions.retrust(RetrustSchema.parse(p).path),
    'agent.respond': (p: { chatId: string; requestId: string; response: InteractionResponse }) =>
      sessions.respond(String(p.chatId), String(p.requestId), p.response),
    'agent.setMode': (p: { chatId: string; mode: PermissionModeId }) => sessions.setMode(String(p.chatId), p.mode),
    'agent.setModel': (p: { chatId: string; model: string }) => sessions.setModel(String(p.chatId), String(p.model)),
    'agent.restart': (p: { chatId: string; effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'; cwd?: string; appendPrompt?: string }) =>
      sessions.restartWith(String(p.chatId), {
        effort: p.effort,
        cwd: p.cwd,
        appendPrompt: typeof p.appendPrompt === 'string' ? p.appendPrompt.slice(0, 20_000) : undefined,
      }),
    'agent.close': (p: { chatId: string }) => sessions.close(String(p.chatId)),
    'agent.release': (p: { chatId: string }) => sessions.release(String(p.chatId)),
    'agent.snapshot': (p: { chatId: string; sinceSeq?: number }) => sessions.snapshot(String(p.chatId), Number(p.sinceSeq ?? 0)),
    'agent.list': () => sessions.list(),
    'agent.models': () => sessions.modelChoices(),
    // разовый запрос без инструментов и без записи сессии (✨ сообщение коммита)
    'oneshot.text': (p: unknown) => oneShot(p),
    'limits.get': async (p: { force?: boolean }) => {
      await pollLimits(!!p?.force)
      return limits
    },
    // аккаунты: проверка, входы в изолированных папках, данные журнала чата для «Продолжить»
    'account.check': (p: unknown) => {
      assertVpn(ctx)
      return checkAccount(ctx, accounts, Id.parse(p).id)
    },
    'login.start': (p: unknown) => {
      assertVpn(ctx)
      return logins.start(Id.parse(p).id)
    },
    'login.code': (p: unknown) => {
      const r = LoginCode.parse(p)
      return logins.submitCode(r.id, r.code)
    },
    'login.cancel': (p: unknown) => logins.cancel(Id.parse(p).id),
    'login.state': (p: unknown) => logins.state(Id.parse(p).id),
    'transcript.meta': (p: unknown) => sessions.transcripts.load(Id.parse(p).id)?.meta ?? null,
  }
}

function attachWindowPort(port: MessagePortMain): void {
  const like: PortLike = {
    postMessage: (m) => port.postMessage(m),
    onMessage: (listener) => {
      const h = (e: Electron.MessageEvent) => listener(e.data)
      port.on('message', h)
      return () => port.off('message', h)
    },
  }
  const peer = new RpcPeer(like, windowHandlers())
  peers.add(peer)
  port.on('close', () => {
    peers.delete(peer)
    peer.close()
  })
  port.start()
  void pollLimits()
}

control = new RpcPeer(parentPortLike(), {
  ping: () => ({ pid: process.pid, node: process.versions.node, sessions: sessions.list().length }),
  'proxy.set': (p: { url: string | null; noProxy: string }) => {
    ctx.proxy = { url: p.url, noProxy: p.noProxy }
    return true
  },
  // сжатие в простое (sessions/idleCompact.ts): «Настройки» → «Чат», присылает main при запуске и при смене
  'compact.set': (p: unknown) => {
    ctx.idleCompact = z.object({ enabled: z.boolean(), minTokens: z.number().int().min(0).max(10_000_000), prompt: z.string().max(2000) }).parse(p)
    return true
  },
  // «Работать только при подключённом VPN»: сеть пропала — входы прервать, ходы остановить, процессы агентов закрыть
  'vpn.set': (p: unknown) => {
    const r = z.object({ required: z.boolean(), up: z.boolean() }).parse(p)
    const was = vpnBlocked(ctx.vpn)
    ctx.vpn = { required: r.required, up: r.up }
    if (!was && vpnBlocked(ctx.vpn)) {
      logins.cancelAll()
      void sessions.vpnLost().then(
        (n) => log('warn', `VPN пропал: остановлено чатов — ${n}`),
        (err: Error) => log('error', `VPN пропал: остановка чатов не удалась — ${err.message}`),
      )
    }
    return true
  },
  // main удаляет аккаунт: вход в его папке надо прервать до удаления папки
  'login.cancel': (p: { id: string }) => logins.cancel(String(p.id)),
  shutdown: async () => {
    logins.cancelAll()
    sessions.closeAll()
    await killAll()
    return true
  },
})

// порты окон приходят отдельным сообщением с передачей MessagePort
process.parentPort.on('message', (e: Electron.MessageEvent) => {
  const data = e.data as { type?: string } | undefined
  if (data?.type === 'window-port' && e.ports[0]) attachWindowPort(e.ports[0])
})

process.on('uncaughtException', (err) => log('error', `uncaught: ${err.stack ?? err.message}`))
process.on('unhandledRejection', (err) => log('error', `unhandled: ${String((err as Error)?.stack ?? err)}`))
log('info', `engine запущен, pid ${process.pid}, claude.exe: ${ctx.claudeExe}`)
control.emit('ready', { pid: process.pid })

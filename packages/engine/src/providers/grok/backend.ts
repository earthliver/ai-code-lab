import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { randomUUID } from 'node:crypto'
import { redactSecrets } from '@efpat/shared'
import { t } from '@efpat/shared/i18n'
import { buildChildEnv } from '../../proc/env'
import { killTree, spawnHidden } from '../../proc/spawn'
import type { EngineContext } from '../../context'
import type { ChatBackend, ChatRequest, ChatResult, ChatSink } from '../chat/types'
import { GROK_REQUIREMENTS_TOML, GROK_SYSTEM, checkGrokInit, checkInspectReport, grokConfigToml, grokEnv, parseGrokLine, replayPrompt } from './protocol'

/** Один процесс grok за раз: тогда его папку sessions можно чистить, не задевая другой ход. */
let queue: Promise<unknown> = Promise.resolve()
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const next = queue.then(fn, fn)
  queue = next.catch(() => undefined)
  return next
}

const listDir = (p: string) => (existsSync(p) ? new Set(readdirSync(p)) : new Set<string>())
const remove = (p: string) => {
  try {
    rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {
    // очистка не должна подменять итог хода
  }
}

/** Подготовить папку аккаунта: наши config.toml и requirements.toml (перезаписываются при каждом запуске). */
export function writeGrokConfig(home: string): string[] {
  mkdirSync(home, { recursive: true })
  const files: [string, string][] = [
    [join(home, 'config.toml'), grokConfigToml(home)],
    [join(home, 'requirements.toml'), GROK_REQUIREMENTS_TOML],
  ]
  for (const [p, body] of files) if (!existsSync(p) || readFileSync(p, 'utf8') !== body) writeFileSync(p, body, 'utf8')
  return files.map(([p]) => p)
}

/** `grok inspect --json` в папке аккаунта → список нарушений (пусто — можно запускать). */
export function grokInspect(exe: string, home: string, cwd: string, env: Record<string, string>): Promise<string[]> {
  const ours = [join(home, 'config.toml'), join(home, 'requirements.toml')]
  return new Promise((resolve) => {
    execFile(exe, ['inspect', '--json'], { cwd, env, windowsHide: true, timeout: 30_000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      if (err && !stdout) return resolve([t('grok inspect не выполнился: {error}', { error: redactSecrets(err.message).slice(0, 200) })])
      try {
        resolve(checkInspectReport(JSON.parse(stdout), ours))
      } catch {
        resolve([t('grok inspect вернул не JSON')])
      }
    })
  })
}

/**
 * Grok (подписка SuperGrok Business): каждый ход — новый процесс `grok -p` в изолированной папке
 * аккаунта, история передаётся текстом, инструментов нет. После хода папка sessions (там хранится
 * текст запросов) и новые логи удаляются.
 */
export class GrokBackend implements ChatBackend {
  readonly provider = 'grok-subscription' as const

  constructor(
    private readonly ctx: EngineContext,
    private readonly home: string,
  ) {}

  run(req: ChatRequest, sink: ChatSink, signal: AbortSignal): Promise<ChatResult> {
    return exclusive(() => this.turn(req, sink, signal))
  }

  private async turn(req: ChatRequest, sink: ChatSink, signal: AbortSignal): Promise<ChatResult> {
    const exe = this.ctx.grokExe
    if (!exe) return { stop: 'error', error: { code: 'CLI_NOT_FOUND', message: (process.platform === 'win32' ? t('Grok Build не установлен (нет grok.exe)') : t('Grok Build не установлен (нет ~/.grok/bin/grok)')) } }
    if (!existsSync(join(this.home, 'auth.json'))) return { stop: 'error', error: { code: 'AUTH_EXPIRED', message: t('Grok: нужно войти — «Аккаунты» → Grok → «Войти»') } }
    writeGrokConfig(this.home)
    const dir = join(this.home, 'work', randomUUID())
    mkdirSync(dir, { recursive: true })
    const env = grokEnv(buildChildEnv({ kind: 'grok', proxy: this.ctx.proxy, home: this.home }), this.home)
    env.TEMP = env.TMP = join(dir, 'tmp')
    mkdirSync(env.TEMP, { recursive: true })
    const logsBefore = listDir(join(this.home, 'logs'))
    try {
      const problems = await grokInspect(exe, this.home, dir, env)
      if (problems.length)
        return { stop: 'error', error: { code: 'POLICY_BLOCKED', message: t('Grok не запущен: окружение не изолировано ({problems})', { problems: problems.join('; ') }) } }
      if (signal.aborted) return { stop: 'interrupted' }
      const prompt = replayPrompt(req.messages)
      writeFileSync(join(dir, 'prompt.md'), prompt, 'utf8')
      const effort = req.effort === 'max' ? 'xhigh' : req.effort
      const args = [
        '--prompt-file', join(dir, 'prompt.md'),
        '--output-format', 'streaming-messages-json', '--include-partial-messages',
        '-m', req.model,
        ...(effort ? ['--reasoning-effort', effort] : []),
        '--system-prompt-override', req.system ?? GROK_SYSTEM,
        '--tools', 'search_tool',
        '--disallowed-tools', 'Agent',
        '--permission-mode', 'dontAsk',
        '--no-memory', '--no-subagents', '--no-plan', '--disable-web-search', '--no-alt-screen',
        '--max-turns', '1',
        '--cwd', dir,
      ]
      return await this.spawnTurn(exe, args, dir, env, sink, signal)
    } finally {
      // текст запросов не остаётся в папке Grok: sessions — целиком, логи — новые
      for (const name of listDir(join(this.home, 'sessions'))) remove(join(this.home, 'sessions', name))
      for (const name of listDir(join(this.home, 'logs'))) if (!logsBefore.has(name)) remove(join(this.home, 'logs', name))
      remove(dir)
    }
  }

  private spawnTurn(exe: string, args: string[], dir: string, env: Record<string, string>, sink: ChatSink, signal: AbortSignal): Promise<ChatResult> {
    return new Promise((resolve) => {
      const proc = spawnHidden({ command: exe, args, cwd: dir, env, onStderr: (line) => this.ctx.log('debug', `[grok] ${redactSecrets(line).trimEnd()}`) })
      proc.stdin?.end()
      let result: ChatResult | null = null
      let exited = false
      let initSeen = false
      let streamed = false
      const settle = () => {
        if (!result || !exited) return
        signal.removeEventListener('abort', onAbort)
        resolve(result)
      }
      const finish = (r: ChatResult) => {
        if (result) return
        result = r
        // результат приходит раньше, чем grok допишет свои файлы: ждём выхода (иначе очистка мешает)
        if (!exited)
          setTimeout(() => {
            if (exited) return
            if (proc.pid) void killTree(proc.pid)
            setTimeout(() => {
              exited = true
              settle()
            }, 3000)
          }, 10_000)
        settle()
      }
      const violation = (why: string) => {
        this.ctx.log('warn', `Grok: нарушение изоляции — ${why}`)
        if (proc.pid) void killTree(proc.pid)
        finish({ stop: 'error', error: { code: 'POLICY_BLOCKED', message: t('Grok остановлен: {reason}', { reason: why }) } })
      }
      const onAbort = () => {
        if (proc.pid) void killTree(proc.pid)
        finish({ stop: 'interrupted' })
      }
      if (signal.aborted) return onAbort()
      signal.addEventListener('abort', onAbort, { once: true })

      createInterface({ input: proc.stdout! }).on('line', (line) => {
        const p = parseGrokLine(line)
        if (p.kind === 'hook') return violation(t('в сессии сработал хук ({name})', { name: p.name }))
        if (p.kind === 'init' && !initSeen) {
          initSeen = true
          const problems = checkGrokInit(p)
          if (problems.length) return violation(problems.join('; '))
        } else if (p.kind === 'tool') {
          if (p.name !== 'search_tool') return violation(t('модель вызвала инструмент {name}', { name: p.name }))
        } else if (p.kind === 'text') {
          streamed = true
          sink.text(p.text)
        } else if (p.kind === 'thinking') sink.thinking(p.text)
        else if (p.kind === 'result') {
          if (!streamed && p.text) sink.text(p.text)
          finish({
            stop: p.ok ? (p.stop === 'max_tokens' ? 'max_tokens' : 'end_turn') : 'error',
            usage: { input: p.usage.input, output: p.usage.output, cacheRead: p.usage.cacheRead, cacheWrite: 0 },
            // стоимость хода по тарифам, как её считает сам Grok (по подписке — оценка, не счёт); процесс — на ход
            ...(p.costUsd !== undefined ? { costUsd: p.costUsd } : {}),
            ...(p.ok ? {} : { error: { code: /auth|login|401/i.test(p.error ?? '') ? 'AUTH_EXPIRED' : 'INTERNAL', message: `Grok: ${redactSecrets(p.error ?? t('ошибка')).slice(0, 300)}` } }),
            contextWindow: 256_000,
          } as ChatResult)
        }
      })
      proc.on('error', (err) => {
        exited = true
        finish({ stop: 'error', error: { code: 'CLI_CRASHED', message: t('grok не запустился: {error}', { error: err.message }) } })
      })
      proc.on('exit', (code) => {
        exited = true
        finish(code === 0 ? { stop: 'end_turn' } : { stop: 'error', error: { code: 'CLI_CRASHED', message: t('grok завершился с кодом {code}', { code: String(code) }) } })
        settle()
      })
    })
  }
}

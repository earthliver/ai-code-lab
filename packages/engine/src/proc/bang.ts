import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { ShellInfo } from './shells'
import { killTree, spawnHidden } from './spawn'

/**
 * Команда «!» из поля ввода чата (как bash-режим Claude Code CLI): выполняется в папке чата без модели, вывод виден
 * в ленте и уходит агенту вместе со следующим сообщением (blocks — те же теги, что пишет CLI, история их узнаёт).
 * Оболочка — Windows PowerShell по полному пути (F1: голое имя ищется сначала в рабочей папке); в macOS/Linux —
 * оболочка пользователя ($SHELL, zsh в macOS) как login: `-lc <команда>`.
 */
export interface BangResult {
  stdout: string
  stderr: string
  exitCode: number | null
  truncated: boolean
  timedOut: boolean
  durationMs: number
}

export const BANG_TIMEOUT_MS = 10 * 60_000
/** вывод одного потока, символов: хвост важнее начала (ошибки и итоги — в конце) */
export const BANG_MAX_CHARS = 30_000

function powershellPath(): string {
  return join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

/** Хвост потока с пометкой, сколько срезано. */
function tail(s: string): { text: string; cut: boolean } {
  if (s.length <= BANG_MAX_CHARS) return { text: s, cut: false }
  return { text: `…[${s.length - BANG_MAX_CHARS}]…\n` + s.slice(-BANG_MAX_CHARS), cut: true }
}

/** macOS/Linux: оболочка пользователя по полному пути; команда — отдельным аргументом, без экранирования. */
export function posixBangArgs(command: string, env: Record<string, string | undefined>, platform: NodeJS.Platform = process.platform): { command: string; args: string[] } {
  const own = env.SHELL && isAbsolute(env.SHELL) && existsSync(env.SHELL) ? env.SHELL : platform === 'darwin' ? '/bin/zsh' : '/bin/sh'
  return { command: own, args: ['-lc', command] }
}

/** Как запустить команду в выбранной консоли: программа, аргументы, что подать на вход и что убрать после. */
function launch(command: string, shell: ShellInfo | undefined): { exe: string; args: string[]; stdin?: string; cleanup?: () => void; env?: Record<string, string> } {
  if (!shell || shell.id === 'powershell' || shell.id === 'pwsh') {
    // вывод PowerShell — в UTF-8, без полосы прогресса (она пишет мусор в поток); код возврата — последней программы,
    // иначе 1, если упала последняя команда PowerShell. -EncodedCommand — без кавычек и экранирования в командной строке
    const script = [
      "[Console]::OutputEncoding = [Text.Encoding]::UTF8; $OutputEncoding = [Text.Encoding]::UTF8; $ProgressPreference = 'SilentlyContinue'",
      command,
      '$efpatOk = $?',
      'if ($LASTEXITCODE) { exit $LASTEXITCODE } elseif (-not $efpatOk) { exit 1 }',
    ].join('\n')
    const encoded = Buffer.from(script, 'utf16le').toString('base64')
    return { exe: shell?.path ?? powershellPath(), args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded] }
  }
  sweepRunFiles()
  if (shell.id === 'cmd') {
    // многострочный блок cmd — только файлом (выполняется как .cmd: %%, %1 — по правилам пакетного файла); кодовая
    // страница UTF-8, чтобы кириллица в выводе не ломалась
    const file = join(tmpdir(), `${RUN_PREFIX}${randomUUID()}.cmd`)
    writeFileSync(file, ['@echo off', 'chcp 65001 >nul', ...command.split('\n')].join('\r\n') + '\r\n', { encoding: 'utf8', flag: 'wx' })
    return { exe: shell.path, args: ['/d', '/c', file], cleanup: () => rmSync(file, { force: true }) }
  }
  // Git Bash: сценарий — файлом, вход закрыт. Со сценарием на входе (-s) команда, читающая вход (ssh, read, git commit без
  // -m), съела бы следующие строки блока, и выполнилось бы не то, что видно
  const file = join(tmpdir(), `${RUN_PREFIX}${randomUUID()}.sh`)
  writeFileSync(file, command + '\n', { encoding: 'utf8', flag: 'wx' })
  return { exe: shell.path, args: ['--noprofile', '--norc', file.replace(/\\/g, '/')], env: { LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' }, cleanup: () => rmSync(file, { force: true }) }
}

const RUN_PREFIX = 'efpat-run-'
let swept = false
/** Файлы блоков, оставшиеся после аварийного выхода, — убрать при первом запуске блока (старше часа). */
function sweepRunFiles(): void {
  if (swept) return
  swept = true
  try {
    const dir = tmpdir()
    for (const name of readdirSync(dir)) {
      if (!name.startsWith(RUN_PREFIX)) continue
      const path = join(dir, name)
      if (Date.now() - statSync(path).mtimeMs > 3_600_000) rmSync(path, { force: true })
    }
  } catch {
    // папка временных файлов недоступна — не мешает запуску
  }
}

export function runBang(command: string, cwd: string, env: Record<string, string>, signal: AbortSignal, shell?: ShellInfo): Promise<BangResult> {
  const started = Date.now()
  let how: ReturnType<typeof launch>
  try {
    // macOS/Linux — оболочка пользователя; консоли на выбор (кнопка ▶) — только в Windows
    if (process.platform === 'win32') how = launch(command, shell)
    else {
      const sh = posixBangArgs(command, env)
      how = { exe: sh.command, args: sh.args }
    }
  } catch (e) {
    // временный файл не записался (место, антивирус): карточка в ленте получит ошибку, а не будет крутиться
    return Promise.resolve({ stdout: '', stderr: (e as Error).message, exitCode: null, truncated: false, timedOut: false, durationMs: Date.now() - started })
  }
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let timedOut = false
    let child: ReturnType<typeof spawnHidden>
    try {
      child = spawnHidden({
        command: how.exe,
        args: how.args,
        cwd,
        env: how.env ? { ...env, ...how.env } : env,
        signal,
        onStderr: (d) => (stderr = keep(stderr + d)),
      })
    } catch (e) {
      how.cleanup?.()
      resolve({ stdout: '', stderr: (e as Error).message, exitCode: null, truncated: false, timedOut: false, durationMs: Date.now() - started })
      return
    }
    // поток режется на лету: бесконечная команда не раздует память движка (общего для всех чатов)
    let cut = false
    const keep = (s: string) => {
      if (s.length <= BANG_MAX_CHARS * 2) return s
      cut = true
      return s.slice(-BANG_MAX_CHARS)
    }
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', (d: string) => (stdout = keep(stdout + d)))
    child.stdin?.end(how.stdin)
    const timer = setTimeout(() => {
      timedOut = true
      if (child.pid) void killTree(child.pid)
    }, BANG_TIMEOUT_MS)
    const done = (exitCode: number | null) => {
      clearTimeout(timer)
      how.cleanup?.()
      const o = tail(stdout.replace(/\r\n/g, '\n'))
      const e = tail(stderr.replace(/\r\n/g, '\n'))
      resolve({ stdout: o.text, stderr: e.text, exitCode, truncated: cut || o.cut || e.cut, timedOut, durationMs: Date.now() - started })
    }
    child.on('error', (err) => {
      stderr += String(err.message)
      done(null)
    })
    child.on('close', (code) => done(code))
  })
}

/** Теги CLI внутри текста обезврежены (вывод чужого файла не подделает структуру сообщения): `<` + невидимый пробел. */
const defuse = (s: string) => s.replace(/<(\/?)(bash-|local-command-|command-|system-reminder|task-notification)/gi, '<\u200b$1$2')

/** Блоки для модели — как у CLI: `<bash-input>` и отдельным блоком `<bash-stdout>` / `<bash-stderr>`. */
export function bangBlocks(command: string, r: BangResult): string[] {
  return [
    `<bash-input>${defuse(command)}</bash-input>`,
    `<bash-stdout>${defuse(r.stdout.trimEnd())}</bash-stdout><bash-stderr>${defuse(r.stderr.trimEnd())}</bash-stderr>`,
  ]
}

/** команд «!», чей вывод копится до следующего сообщения (по два блока на команду) */
export const BANG_KEEP = 10
/** всего символов накопленного вывода: десять команд по 60 тыс. — это уже 600 тыс. символов в одном сообщении модели */
export const BANG_MAX_TOTAL = 60_000

/** Накопленный вывод плюс новая команда: старые уходят первыми, последняя команда остаётся всегда. */
export function keepBang(pending: readonly string[] | undefined, blocks: readonly string[]): string[] {
  const out = [...(pending ?? []), ...blocks].slice(-BANG_KEEP * 2)
  const size = (a: readonly string[]) => a.reduce((n, s) => n + s.length, 0)
  while (out.length > blocks.length && size(out) > BANG_MAX_TOTAL) out.splice(0, 2)
  return out
}

/**
 * Что из накопленного вывода уходит с этим сообщением. Команда («/compact», «/handoff», скил) — ничего: SDK узнаёт
 * её только в начале сообщения, а вывод впереди сделал бы её обычным текстом для модели. Вывод дождётся следующего.
 */
export function bangForSend(text: string, pending: readonly string[] | undefined): string[] | undefined {
  if (!pending?.length || text.trimStart().startsWith('/')) return undefined
  return [...pending]
}

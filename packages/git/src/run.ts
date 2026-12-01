import { spawn } from 'node:child_process'
import { t } from '@efpat/shared/i18n'
import { DETACH_GROUP, killProcessGroup } from '@efpat/shared/processGroup'
import { sysExe } from './gitPath'

/**
 * Запуск git CLI. Своя тонкая обёртка вместо simple-git: нужны `-z` с кириллическими путями,
 * поток прогресса push/pull с отменой, содержимое из индекса как Buffer и полный контроль окружения.
 */

/**
 * Флаги перед любой командой: пути без экранирования (кириллица как есть), без цвета.
 * core.fsmonitor=false — чтобы `git status` не запускал команду, прописанную в core.fsmonitor чужого
 * репозитория (исполнение кода при автоматическом опросе статуса, F2).
 */
export const BASE_ARGS = ['-c', 'core.quotepath=off', '-c', 'color.ui=false', '-c', 'core.pager=cat', '-c', 'log.showSignature=false', '-c', 'core.fsmonitor=false']

export interface GitRunOptions {
  cwd: string
  /** окружение целиком (прокси, PATH); поверх него ставятся переменные «без интерактива» */
  env?: Record<string, string | undefined>
  input?: string | Buffer
  signal?: AbortSignal
  /** куски stderr по мере поступления (прогресс fetch/pull/push) */
  onStderr?: (chunk: string) => void
  timeoutMs?: number
  /** коды выхода, которые не считаются ошибкой */
  okCodes?: number[]
  /** путь к git.exe (по умолчанию из PATH) */
  gitPath?: string
}

export interface GitResult {
  code: number
  stdout: Buffer
  stderr: string
}

export type GitErrorCode = 'GIT_FAILED' | 'GIT_NOT_FOUND' | 'CANCELLED' | 'TIMEOUT'

export class GitError extends Error {
  constructor(
    message: string,
    readonly code: GitErrorCode,
    readonly exitCode: number | null,
    readonly stderr: string,
  ) {
    super(message)
  }
}

/** Дерево процессов на Windows не гаснет вместе с родителем (git → git-remote-https → GCM); в macOS/Linux — группа. */
function killTree(pid: number): void {
  if (process.platform !== 'win32') {
    void killProcessGroup(pid, 500)
    return
  }
  spawn(sysExe('taskkill.exe'), ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => undefined)
}

/**
 * Окружение git: без вопросов в терминале (их некому показать — процесс скрытый), без редактора
 * (сообщения коммитов передаются через -F -), сообщения по-английски — по ним разбираются ошибки.
 * Git Credential Manager остаётся: его окно входа — отдельное GUI-приложение.
 */
export function gitEnv(base: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
  return {
    ...base,
    GIT_TERMINAL_PROMPT: '0',
    GIT_EDITOR: 'true',
    GIT_SEQUENCE_EDITOR: 'true',
    GIT_MERGE_AUTOEDIT: 'no',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_PAGER: 'cat',
    LC_ALL: 'C',
    LANGUAGE: 'en',
    // git и его дочерние (git-remote-https, GCM) не ищут исполняемые файлы в рабочей папке репозитория
    NoDefaultCurrentDirectoryInExePath: '1',
  }
}

export function runGit(args: string[], opts: GitRunOptions): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) return reject(new GitError(t('Отменено'), 'CANCELLED', null, ''))
    const child = spawn(opts.gitPath ?? 'git', [...BASE_ARGS, ...args], {
      cwd: opts.cwd,
      env: gitEnv(opts.env) as NodeJS.ProcessEnv,
      windowsHide: true,
      detached: DETACH_GROUP,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const out: Buffer[] = []
    const err: Buffer[] = []
    let errLen = 0
    let finished = false
    let killedBy: GitErrorCode | null = null
    const stop = (why: GitErrorCode) => {
      if (finished || killedBy) return
      killedBy = why
      if (child.pid) killTree(child.pid)
    }
    const onAbort = () => stop('CANCELLED')
    opts.signal?.addEventListener('abort', onAbort)
    const timer = opts.timeoutMs ? setTimeout(() => stop('TIMEOUT'), opts.timeoutMs) : undefined

    child.stdout.on('data', (b: Buffer) => out.push(b))
    child.stderr.on('data', (b: Buffer) => {
      // хвост stderr держим ограниченным: прогресс clone/fetch бывает на мегабайты
      if (errLen < 256 * 1024) {
        err.push(b)
        errLen += b.length
      }
      opts.onStderr?.(b.toString('utf8'))
    })
    child.on('error', (e: NodeJS.ErrnoException) => {
      finished = true
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
      if (e.code === 'ENOENT') reject(new GitError(t('Git не найден: установите Git for Windows или укажите путь в настройках'), 'GIT_NOT_FOUND', null, ''))
      else reject(new GitError(e.message, 'GIT_FAILED', null, ''))
    })
    child.on('close', (code) => {
      finished = true
      clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
      const stderr = Buffer.concat(err).toString('utf8')
      if (killedBy) return reject(new GitError(killedBy === 'CANCELLED' ? t('Отменено') : t('Git не ответил вовремя'), killedBy, code, stderr))
      const exit = code ?? -1
      if (exit !== 0 && !(opts.okCodes ?? []).includes(exit)) {
        return reject(new GitError(firstErrorLine(stderr) || t('git {cmd} завершился с кодом {code}', { cmd: args[0] ?? '', code: exit }), 'GIT_FAILED', exit, stderr))
      }
      resolve({ code: exit, stdout: Buffer.concat(out), stderr })
    })
    child.stdin.on('error', () => undefined)
    if (opts.input !== undefined) child.stdin.end(opts.input)
    else child.stdin.end()
  })
}

/** Самая информативная строка ошибки git (fatal:/error:, иначе последняя непустая). */
export function firstErrorLine(stderr: string): string {
  const lines = stderr
    .split(/\r?\n|\r/)
    .map((l) => l.trim())
    .filter(Boolean)
  return lines.find((l) => /^(fatal|error):/i.test(l)) ?? lines[lines.length - 1] ?? ''
}

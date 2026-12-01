import { access, stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import type { GitBranch, GitCommit, GitFileChange, GitRepoState, GitStatus } from '@efpat/shared/git'
import { t } from '@efpat/shared/i18n'
import { GitError, runGit, type GitRunOptions } from './run'
import { LOG_FORMAT, parseLog } from './log'
import { parseStatus } from './status'

export type RunEnv = Pick<GitRunOptions, 'env' | 'gitPath'>

/** больше незакоммиченных файлов не смотрим: свежесть репозитория видна и по части, а статус не должен тормозить */
const EDIT_STAT_LIMIT = 300

/** Самое позднее время изменения среди файлов (удалённых на диске нет — пропускаются). */
async function lastEdit(changes: GitFileChange[]): Promise<number | null> {
  const times = await Promise.all(
    changes
      .filter((c) => c.kind !== 'deleted')
      .slice(0, EDIT_STAT_LIMIT)
      .map((c) => stat(c.abs).then((s) => s.mtimeMs, () => 0)),
  )
  const max = Math.max(0, ...times)
  return max ? Math.round(max) : null
}

/**
 * Один репозиторий: все операции панели Git. Пути в аргументах — от корня репозитория
 * (прямые слэши) или абсолютные; перед `--` всегда стоит разделитель, чтобы путь не стал опцией.
 */
export class GitRepo {
  private gitDir: string | null = null

  constructor(
    readonly root: string,
    private readonly runEnv: RunEnv = {},
  ) {}

  run(args: string[], extra: Partial<GitRunOptions> = {}) {
    return runGit(args, { cwd: this.root, ...this.runEnv, ...extra })
  }

  private async text(args: string[], extra: Partial<GitRunOptions> = {}): Promise<string> {
    return (await this.run(args, extra)).stdout.toString('utf8')
  }

  /** Папка .git (у рабочих деревьев worktree это не `<root>/.git`). */
  async getGitDir(): Promise<string> {
    if (this.gitDir) return this.gitDir
    const out = (await this.text(['rev-parse', '--path-format=absolute', '--git-dir'])).trim()
    this.gitDir = out
    return out
  }

  private async repoState(): Promise<GitRepoState> {
    const d = await this.getGitDir()
    // асинхронно: синхронный вызов в main вешает окно, если диск или облачная папка не отвечает
    const has = (name: string) => access(join(d, name)).then(() => true, () => false)
    const [rebaseMerge, rebaseApply, merge, cherry, revert] = await Promise.all(['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD'].map(has))
    if (rebaseMerge || rebaseApply) return 'rebasing'
    if (merge) return 'merging'
    if (cherry) return 'cherry-picking'
    if (revert) return 'reverting'
    return null
  }

  async status(): Promise<GitStatus> {
    const out = await this.text(['status', '--porcelain=v2', '-z', '--branch', '--show-stash', '--untracked-files=all', '--find-renames'])
    const st = parseStatus(this.root, out)
    const [state, lastCommitAt, lastEditAt] = await Promise.all([this.repoState(), this.commitTime(st.oid), lastEdit([...st.merge, ...st.staged, ...st.changes, ...st.untracked])])
    return { ...st, state, updatedAt: Date.now(), ...(lastCommitAt ? { lastCommitAt } : {}), ...(lastEditAt ? { lastEditAt } : {}) }
  }

  // время коммита HEAD для сортировки «по последнему изменению»: git спрашиваем, только когда HEAD сменился
  private headTime: { oid: string; at: number | null } | null = null

  private async commitTime(oid: string | null): Promise<number | null> {
    if (!oid) return null
    if (this.headTime?.oid !== oid) {
      const at = await this.text(['show', '-s', '--format=%ct', oid, '--']).then(
        (s) => Number(s.trim()) * 1000 || null,
        () => null,
      )
      this.headTime = { oid, at }
    }
    return this.headTime.at
  }

  private rel(paths: string[]): string[] {
    return paths.map((p) => (isAbsolute(p) ? p : resolve(this.root, p)))
  }

  /** Проиндексировать (удалённые тоже) — и отметить конфликт решённым. */
  async stage(paths: string[]): Promise<void> {
    if (!paths.length) return
    await this.run(['add', '-A', '--', ...this.rel(paths)])
  }

  async unstage(paths: string[]): Promise<void> {
    if (!paths.length) return
    const st = await this.status()
    // в репозитории без коммитов HEAD нет — только убрать из индекса
    if (!st.oid) await this.run(['rm', '--cached', '-r', '-q', '--', ...this.rel(paths)])
    else await this.run(['restore', '--staged', '--', ...this.rel(paths)])
  }

  /** Вернуть рабочую копию к индексу (необратимо). Неотслеживаемые файлы удаляет вызывающий — в Корзину. */
  async discard(paths: string[]): Promise<void> {
    if (!paths.length) return
    await this.run(['restore', '--worktree', '--', ...this.rel(paths)])
  }

  async commit(o: { message: string; amend?: boolean; signoff?: boolean; allowEmpty?: boolean }): Promise<string> {
    const args = ['commit', '--cleanup=strip']
    if (o.amend) args.push('--amend')
    if (o.signoff) args.push('--signoff')
    if (o.allowEmpty) args.push('--allow-empty')
    // пустое сообщение: у amend — прежнее, у слияния / cherry-pick — подготовленное git (MERGE_MSG)
    if (!o.message.trim() && (o.amend || (await this.repoState()))) args.push('--no-edit')
    else args.push('-F', '-')
    await this.run(args, { input: o.message })
    return (await this.text(['rev-parse', 'HEAD'])).trim()
  }

  /** Сообщение последнего коммита — для «Изменить последний коммит». */
  async lastMessage(): Promise<string> {
    try {
      return await this.text(['log', '-1', '--format=%B'])
    } catch {
      return ''
    }
  }

  /**
   * Содержимое файла в версии: ref = 'INDEX' (индекс), 'HEAD' или хеш. null — файла в этой версии нет.
   * Возвращает байты: кодировку определяет вызывающий (кириллица в cp1251 бывает и в репозиториях).
   */
  async show(ref: string, path: string): Promise<Buffer | null> {
    const rel = path.replace(/\\/g, '/')
    const spec = ref === 'INDEX' ? `:${rel}` : `${ref}:${rel}`
    try {
      return (await this.run(['show', spec])).stdout
    } catch (e) {
      if (e instanceof GitError && e.code === 'GIT_FAILED' && /does not exist|exists on disk, but not in|bad revision|invalid object name|unknown revision|not in '?HEAD/i.test(e.stderr))
        return null
      throw e
    }
  }

  async log(o: { max?: number; skip?: number; path?: string; all?: boolean; ref?: string } = {}): Promise<GitCommit[]> {
    const args = ['log', LOG_FORMAT, '--topo-order', '-n', String(o.max ?? 200)]
    if (o.skip) args.push('--skip', String(o.skip))
    if (o.all) args.push('--all')
    else if (o.ref) args.push(o.ref)
    if (o.path) args.push('--follow', '--', o.path)
    try {
      return parseLog(await this.text(args))
    } catch (e) {
      // репозиторий без коммитов
      if (e instanceof GitError && /does not have any commits|bad default revision|unknown revision/i.test(e.stderr)) return []
      throw e
    }
  }

  /** Файлы коммита относительно первого родителя (у первого коммита — относительно пустого дерева). */
  async commitFiles(hash: string): Promise<GitFileChange[]> {
    const out = await this.text(['show', '--format=', '--name-status', '-z', '-M', '--diff-merges=first-parent', hash])
    const recs = out.split('\0').filter((x, i, a) => x !== '' || i < a.length - 1)
    const files: GitFileChange[] = []
    for (let i = 0; i < recs.length; i++) {
      const code = recs[i]!.trim()
      if (!code) continue
      const letter = code[0]!
      if (letter === 'R' || letter === 'C') {
        const orig = recs[++i] ?? ''
        const path = recs[++i] ?? ''
        files.push({ path, abs: join(this.root, path), orig, kind: letter === 'R' ? 'renamed' : 'copied', letter })
      } else {
        const path = recs[++i] ?? ''
        const kind = letter === 'A' ? 'added' : letter === 'D' ? 'deleted' : letter === 'T' ? 'typechange' : 'modified'
        files.push({ path, abs: join(this.root, path), kind, letter })
      }
    }
    return files
  }

  async branches(): Promise<GitBranch[]> {
    const fmt = '%(refname)%00%(objectname:short)%00%(upstream:short)%00%(upstream:track)%00%(committerdate:unix)%00%(HEAD)'
    const out = await this.text(['for-each-ref', `--format=${fmt}`, '--sort=-committerdate', 'refs/heads', 'refs/remotes'])
    const list: GitBranch[] = []
    for (const line of out.split('\n')) {
      if (!line.trim()) continue
      const [ref, short, upstream, track, date, head] = line.split('\0')
      if (!ref || ref.endsWith('/HEAD')) continue
      const remote = ref.startsWith('refs/remotes/')
      list.push({
        name: ref.replace(/^refs\/(heads|remotes)\//, ''),
        remote,
        current: head === '*',
        short: short ?? '',
        upstream: upstream || undefined,
        track: track || undefined,
        date: Number(date) * 1000,
      })
    }
    return list
  }

  async checkout(branch: string): Promise<void> {
    await this.run(['switch', branch])
  }

  async createBranch(name: string, from?: string): Promise<void> {
    await this.run(['switch', '-c', name, ...(from ? [from] : [])])
  }

  /** Взять удалённую ветку: локальная с тем же именем, следящая за удалённой. */
  async checkoutRemote(remoteBranch: string): Promise<void> {
    await this.run(['switch', '--track', remoteBranch])
  }

  async remotes(): Promise<string[]> {
    return (await this.text(['remote']))
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
  }

  /**
   * fetch / pull / push с прогрессом (stderr, строки через \r) и отменой. push без upstream —
   * с `-u <единственный remote> <ветка>`.
   */
  async sync(op: 'fetch' | 'pull' | 'push', o: { signal?: AbortSignal; onProgress?: (line: string) => void } = {}): Promise<string> {
    let args: string[]
    if (op === 'fetch') args = ['fetch', '--all', '--prune', '--progress']
    else if (op === 'pull') args = ['pull', '--progress', '--no-edit']
    else {
      const st = await this.status()
      args = ['push', '--progress']
      if (!st.upstream && st.head) {
        const remotes = await this.remotes()
        const remote = remotes.includes('origin') ? 'origin' : remotes[0]
        if (!remote) throw new GitError(t('У репозитория нет удалённого (remote) — отправлять некуда'), 'GIT_FAILED', null, '')
        args.push('-u', remote, st.head)
      }
    }
    let tail = ''
    const res = await this.run(args, {
      signal: o.signal,
      onStderr: (chunk) => {
        tail += chunk
        const parts = tail.split(/\r|\n/)
        tail = parts.pop() ?? ''
        const last = parts.map((x) => x.trim()).filter(Boolean).pop()
        if (last) o.onProgress?.(last)
      },
    })
    return (res.stderr + res.stdout.toString('utf8')).trim()
  }

  /** Проиндексированный дифф для сообщения коммита от ИИ: сводка + сам дифф, обрезанный. */
  async stagedDiff(maxBytes = 40_000): Promise<{ stat: string; diff: string; truncated: boolean }> {
    // --no-textconv/--no-ext-diff: не запускать команды diff.*.textconv/GIT_EXTERNAL_DIFF из чужого репозитория (F2)
    const stat = await this.text(['diff', '--cached', '--no-color', '--no-ext-diff', '--no-textconv', '-M', '--stat=120'])
    const diff = await this.text(['diff', '--cached', '--no-color', '--no-ext-diff', '--no-textconv', '-M', '-U2'])
    const truncated = Buffer.byteLength(diff) > maxBytes
    return { stat: stat.trim(), diff: truncated ? diff.slice(0, maxBytes) : diff, truncated }
  }
}

/** Корень репозитория, в котором лежит папка (или null). */
export async function repoRootOf(dir: string, env: RunEnv = {}): Promise<string | null> {
  try {
    const out = (await runGit(['rev-parse', '--show-toplevel'], { cwd: dir, ...env })).stdout.toString('utf8').trim()
    return out ? resolve(out) : null
  } catch {
    return null
  }
}

import { join } from 'node:path'
import type { GitChangeKind, GitFileChange, GitStatus } from '@efpat/shared/git'
import { t } from '@efpat/shared/i18n'

/**
 * Разбор `git status --porcelain=v2 -z --branch --show-stash --untracked-files=all`.
 * С -z каждая запись кончается NUL, у переименования после пути идёт ещё одно поле — прежнее имя.
 * Пути — сырые байты UTF-8 (core.quotepath=off), поэтому кириллица приходит как есть.
 */

const KIND: Record<string, GitChangeKind> = { M: 'modified', A: 'added', D: 'deleted', R: 'renamed', C: 'copied', T: 'typechange' }

function change(root: string, path: string, letter: string, orig?: string): GitFileChange {
  return { path, abs: join(root, path), orig, kind: KIND[letter] ?? 'modified', letter }
}

/** Отделить первые n полей по пробелу; остаток (путь, в нём бывают пробелы) — целиком. */
function fields(rec: string, n: number): { parts: string[]; rest: string } {
  const parts: string[] = []
  let i = 0
  for (let k = 0; k < n; k++) {
    const j = rec.indexOf(' ', i)
    if (j < 0) return { parts, rest: '' }
    parts.push(rec.slice(i, j))
    i = j + 1
  }
  return { parts, rest: rec.slice(i) }
}

export function parseStatus(root: string, out: string): Omit<GitStatus, 'state' | 'updatedAt'> {
  const st: Omit<GitStatus, 'state' | 'updatedAt'> = { root, head: null, oid: null, ahead: 0, behind: 0, stash: 0, merge: [], staged: [], changes: [], untracked: [] }
  const recs = out.split('\0')
  for (let i = 0; i < recs.length; i++) {
    const rec = recs[i]!
    if (!rec) continue
    const tag = rec[0]
    if (tag === '#') {
      const [, key, ...rest] = rec.split(' ')
      const val = rest.join(' ')
      if (key === 'branch.oid') st.oid = val === '(initial)' ? null : val
      else if (key === 'branch.head') st.head = val === '(detached)' ? null : val
      else if (key === 'branch.upstream') st.upstream = val
      else if (key === 'branch.ab') {
        const m = /^\+(\d+) -(\d+)$/.exec(val)
        if (m) {
          st.ahead = Number(m[1])
          st.behind = Number(m[2])
        }
      } else if (key === 'stash') st.stash = Number(val) || 0
      continue
    }
    if (tag === '1') {
      // 1 XY sub mH mI mW hH hI path
      const { parts, rest } = fields(rec, 8)
      const xy = parts[1] ?? '..'
      if (xy[0] !== '.') st.staged.push(change(root, rest, xy[0]!))
      if (xy[1] !== '.') st.changes.push(change(root, rest, xy[1]!))
      continue
    }
    if (tag === '2') {
      // 2 XY sub mH mI mW hH hI Xscore path \0 origPath
      const { parts, rest } = fields(rec, 9)
      const xy = parts[1] ?? '..'
      const orig = recs[++i] ?? ''
      if (xy[0] !== '.') st.staged.push(change(root, rest, xy[0]!, orig))
      if (xy[1] !== '.') st.changes.push(change(root, rest, xy[1]!, xy[0] === '.' ? orig : undefined))
      continue
    }
    if (tag === 'u') {
      // u XY sub m1 m2 m3 mW h1 h2 h3 path
      const { parts, rest } = fields(rec, 10)
      st.merge.push({ ...change(root, rest, '!'), kind: 'conflict', letter: '!', conflict: parts[1] })
      continue
    }
    if (tag === '?') {
      st.untracked.push({ ...change(root, rec.slice(2), '?'), kind: 'untracked', letter: 'U' })
    }
  }
  return st
}

/** Ветка и счётчики из `# branch.*` для краткой сводки (строка состояния). */
export function describeBranch(st: Pick<GitStatus, 'head' | 'oid'>): string {
  if (st.head) return st.head
  return st.oid ? st.oid.slice(0, 8) : t('(нет коммитов)')
}

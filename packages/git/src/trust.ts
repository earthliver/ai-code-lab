import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'

/**
 * Разбор .git/config репозитория на ключи, которые исполняют внешнюю команду при обычных операциях git
 * (status, diff, checkout, commit, pull/push). Такой репозиторий, полученный из архива или общей папки,
 * мог бы выполнить код при одном лишь открытии рабочей области (F2). Возвращает список причин (пусто — чисто).
 *
 * Разбор лёгкий (построчный INI): нам важно присутствие опасного ключа, а не точное значение.
 * core.fsmonitor не считается опасным — приложение глушит его флагом `-c core.fsmonitor=false`.
 */

/** Значение credential.helper похоже на команду (а не на встроенный помощник manager/store/cache/wincred). */
function helperIsCommand(val: string): boolean {
  const v = val.replace(/^"|"$/g, '').trim()
  if (!v) return false
  return /^!/.test(v) || /[\\/]/.test(v) || /\.(exe|cmd|bat|ps1|sh)(\s|$)/i.test(v)
}

/** Опасен ли ключ `section` / `key` (section — с подсекцией через точку, в нижнем регистре). */
function dangerReason(section: string, key: string, val: string): string | null {
  const base = section.split('.')[0]!
  switch (base) {
    case 'core':
      // hooksPath намеренно НЕ флагим: хуки (husky и пр.) запускаются только при явных действиях (commit/checkout),
      // а не при автоматическом status; к тому же обычная папка .git/hooks всё равно есть и её не отследить.
      if (['sshcommand', 'askpass', 'gitproxy', 'alternaterefscommand'].includes(key)) return `core.${key}`
      return null
    case 'filter':
      if (['clean', 'smudge', 'process'].includes(key)) return `${section}.${key}`
      return null
    case 'diff':
      if (['command', 'textconv'].includes(key)) return `${section}.${key}`
      return null
    case 'merge':
      if (key === 'driver') return `${section}.driver`
      return null
    case 'credential':
      if (key === 'helper' && helperIsCommand(val)) return 'credential.helper'
      return null
    case 'remote':
      if (['uploadpack', 'receivepack'].includes(key)) return `${section}.${key}`
      return null
    case 'gpg':
      if (key === 'program') return `${section}.program`
      return null
    case 'include':
    case 'includeif':
      if (key === 'path') return 'include'
      return null
    default:
      return null
  }
}

/** Обход записей .git/config: секция (с подсекцией через точку, база в нижнем регистре), ключ, значение. */
export function forEachConfigEntry(text: string, cb: (section: string, key: string, val: string, sub?: string) => void): void {
  let section = ''
  let sub: string | undefined
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#') || line.startsWith(';')) continue
    const sec = /^\[([^\]]+)\]/.exec(line)
    if (sec) {
      const inner = sec[1]!.trim()
      const m = /^(\S+)(?:\s+"(.*)")?$/.exec(inner)
      const base = (m?.[1] ?? inner).toLowerCase()
      sub = m?.[2]
      section = sub !== undefined ? `${base}.${sub.toLowerCase()}` : base.toLowerCase()
      continue
    }
    const eq = line.indexOf('=')
    const key = (eq >= 0 ? line.slice(0, eq) : line).trim().toLowerCase()
    const val = eq >= 0 ? line.slice(eq + 1).trim() : ''
    if (key) cb(section, key, val, sub)
  }
}

function scanConfig(text: string): string[] {
  const reasons = new Set<string>()
  forEachConfigEntry(text, (section, key, val) => {
    const r = dangerReason(section, key, val)
    if (r) reasons.add(r)
  })
  return [...reasons]
}

/** Путь UNC (`\\server\share`) или `\\?\` / `\\.\` — git и наблюдатель пойдут по сети (хеш NTLM). */
export function isUncPath(p: string): boolean {
  return /^\\\\/.test(p) || /^\/\//.test(p)
}

/** Путь к файлу config репозитория и признак «gitdir вне локального диска». null — не репозиторий/не прочитать. */
export async function gitConfigLocation(repoRoot: string): Promise<{ config: string; offLocal: boolean } | null> {
  const dotgit = join(repoRoot, '.git')
  let st
  try {
    st = await stat(dotgit)
  } catch {
    return null
  }
  if (st.isDirectory()) return { config: join(dotgit, 'config'), offLocal: false }
  // .git — файл (worktree/submodule): «gitdir: <путь>»
  try {
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(await readFile(dotgit, 'utf8'))
    if (!m) return null
    const gd = isAbsolute(m[1]!) ? m[1]! : resolve(repoRoot, m[1]!)
    return { config: join(gd, 'config'), offLocal: isUncPath(gd) }
  } catch {
    return null
  }
}

/**
 * Причины, по которым репозиторий считается недоверенным (исполняемые ключи в .git/config, gitdir по сети).
 * Пустой массив — репозиторий безопасно открывать автоматически.
 */
export async function inspectGitConfig(repoRoot: string): Promise<string[]> {
  const loc = await gitConfigLocation(repoRoot)
  if (!loc) return []
  const reasons: string[] = []
  if (loc.offLocal) reasons.push('gitdir') // код причины (сетевой путь gitdir); показывается как есть
  try {
    reasons.push(...scanConfig(await readFile(loc.config, 'utf8')))
  } catch {
    // нет config или не прочитать — опасных ключей не видно
  }
  return [...new Set(reasons)]
}

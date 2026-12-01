import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { forEachConfigEntry, gitConfigLocation } from './trust'

/**
 * Адреса удалённых репозиториев: какой из них на внешнем сервере (GitLab, GitHub, любой git по сети), а какой —
 * локальная папка. Читается тот же `.git/config`, что разбирает проверка F2 (`inspectGitConfig`), — без запуска git:
 * список репозиториев обновляется часто, а процесс на каждый — дорого.
 */

export type RemoteProtocol = 'ssh' | 'https' | 'http' | 'git'

export interface ParsedRemote {
  protocol: RemoteProtocol
  /** имя хоста в нижнем регистре (у алиаса из ~/.ssh/config — уже настоящий HostName) */
  host: string
  port?: number
  /** путь проекта на сервере без ведущего «/» и «.git»: `group/project` */
  path: string
  /** адрес без пароля и токена (https://user:token@… → https://…) — его можно показывать */
  url: string
}

export interface ConfigRemote {
  name: string
  url: string
}

/** Локальный путь, а не сервер: `C:\…`, `C:/…`, `\\server\share` (сетевая папка — тоже не «внешний git»), `/…`, `./…`. */
function isLocalPath(u: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(u) || /^[\\/]/.test(u) || /^\.\.?([\\/]|$)/.test(u) || /^file:/i.test(u)
}

function cleanPath(p: string): string {
  return p
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '')
}

/**
 * Разбор адреса удалённого. null — локальная папка, `file://` или неразобранный вид (метку «внешний» не ставим).
 * Виды: `git@host:ns/proj.git` (scp), `ssh://[user@]host[:port]/ns/proj.git` (и `git+ssh://`), `https://…`, `git://…`.
 */
export function parseRemoteUrl(raw: string, aliases?: ReadonlyMap<string, string>): ParsedRemote | null {
  const u = raw.trim().replace(/^"|"$/g, '')
  if (!u || isLocalPath(u)) return null
  const resolveHost = (h: string) => {
    const host = h.toLowerCase()
    return aliases?.get(host) ?? host
  }
  const url = /^([a-z][a-z0-9+.-]*):\/\/(?:([^@/]*)@)?(\[[^\]]+\]|[^/:?#]+)(?::(\d+))?(\/[^?#]*)?/i.exec(u)
  if (url) {
    const scheme = url[1]!.toLowerCase()
    const protocol: RemoteProtocol | null =
      scheme === 'https' ? 'https' : scheme === 'http' ? 'http' : scheme === 'git' ? 'git' : /^(ssh|git\+ssh|ssh\+git)$/.test(scheme) ? 'ssh' : null
    if (!protocol) return null
    const host = resolveHost(url[3]!)
    const port = url[4] ? Number(url[4]) : undefined
    const path = cleanPath(url[5] ?? '')
    if (!host || !path) return null
    // в https пользователь бывает токеном (oauth2:glpat-…) — userinfo не показываем вовсе; у ssh остаётся «git@»
    const user = protocol === 'ssh' && url[2] && !url[2].includes(':') ? `${url[2]}@` : ''
    const shown = `${protocol === 'ssh' ? 'ssh' : protocol}://${user}${url[3]!.toLowerCase()}${port ? `:${port}` : ''}/${path}${/\.git$/i.test(url[5] ?? '') ? '.git' : ''}`
    return { protocol, host, ...(port ? { port } : {}), path, url: shown }
  }
  // scp-вид: [user@]host:path — двоеточие раньше первого слэша
  const scp = /^(?:([^@/\\:]+)@)?([^@/\\:]+):(?!\/\/)([^\\].*)$/.exec(u)
  // одна буква перед двоеточием — диск Windows (`c:repo`), а не хост
  if (scp && scp[2]!.length > 1) {
    const host = resolveHost(scp[2]!)
    const path = cleanPath(scp[3]!)
    if (!path) return null
    return { protocol: 'ssh', host, path, url: `${scp[1] ? `${scp[1]}@` : ''}${scp[2]!.toLowerCase()}:${scp[3]}` }
  }
  return null
}

/** Удалённые из .git/config: `[remote "origin"] url = …` (pushurl не берём — показываем, откуда тянем). */
export function remotesFromConfig(text: string): ConfigRemote[] {
  const out: ConfigRemote[] = []
  forEachConfigEntry(text, (section, key, val, sub) => {
    if (!section.startsWith('remote.') || key !== 'url' || sub === undefined) return
    const url = val.replace(/\s+[#;].*$/, '').replace(/^"|"$/g, '')
    if (url && !out.some((r) => r.name === sub)) out.push({ name: sub, url })
  })
  return out
}

/** Удалённые репозитория (`.git` папкой или файлом worktree). Нет config — пусто. */
export async function readRemotes(repoRoot: string): Promise<ConfigRemote[]> {
  const loc = await gitConfigLocation(repoRoot)
  if (!loc || loc.offLocal) return []
  try {
    return remotesFromConfig(await readFile(loc.config, 'utf8'))
  } catch {
    return []
  }
}

/**
 * Какой удалённый показывать: origin, если он на сервере, иначе первый сетевой. Нет сетевых — null (репозиторий
 * локальный, метки нет). `others` — сколько ещё удалённых.
 */
export function pickPrimaryRemote(remotes: ConfigRemote[], aliases?: ReadonlyMap<string, string>): { name: string; parsed: ParsedRemote; others: number } | null {
  const parsed = remotes.map((r) => ({ name: r.name, parsed: parseRemoteUrl(r.url, aliases) }))
  const pick = parsed.find((r) => r.name === 'origin' && r.parsed) ?? parsed.find((r) => r.parsed)
  if (!pick?.parsed) return null
  return { name: pick.name, parsed: pick.parsed, others: remotes.length - 1 }
}

/**
 * Алиасы из ~/.ssh/config: `Host work` + `HostName gitlab.example.com` → work → gitlab.example.com (без масок `*`, `?`).
 * Ключи в нижнем регистре.
 */
export function sshAliasesFromConfig(text: string): Map<string, string> {
  const out = new Map<string, string>()
  let hosts: string[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim()
    if (!line) continue
    const m = /^([^\s=]+)\s*=?\s*(.+)$/.exec(line)
    if (!m) continue
    const key = m[1]!.toLowerCase()
    const val = m[2]!.trim()
    if (key === 'host') hosts = val.split(/\s+/).filter((h) => !/[*?!]/.test(h)).map((h) => h.toLowerCase())
    else if (key === 'match') hosts = []
    else if (key === 'hostname') for (const h of hosts) if (!out.has(h)) out.set(h, val.toLowerCase())
  }
  return out
}

export async function readSshAliases(home: string = homedir()): Promise<Map<string, string>> {
  try {
    return sshAliasesFromConfig(await readFile(join(home, '.ssh', 'config'), 'utf8'))
  } catch {
    return new Map()
  }
}

/** Вид сервера по имени хоста, пока подключения нет: github.com — GitHub, gitlab.* — GitLab, иначе неизвестно. */
export function guessForgeKind(host: string): 'gitlab' | 'github' | undefined {
  const h = host.toLowerCase()
  if (h === 'github.com' || h.endsWith('.github.com') || h.startsWith('github.')) return 'github'
  if (h === 'gitlab.com' || h.startsWith('gitlab.') || h.includes('.gitlab.')) return 'gitlab'
  return undefined
}

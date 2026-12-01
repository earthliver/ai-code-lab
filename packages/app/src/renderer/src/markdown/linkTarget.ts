// Куда ведёт ссылка из ответа модели или документа Markdown. Чистые функции без окна и без диска: какие пути
// проверить и на какую строку перейти. Есть ли файл — решает вызывающий (files/openLink.ts спрашивает main).
import { normalizePath } from '../files/paths'

export type LinkTarget =
  | { kind: 'web'; url: string }
  /** paths — кандидаты по убыванию правдоподобия: первый существующий и есть цель */
  | { kind: 'file'; paths: string[]; line?: number; endLine?: number }
  | { kind: 'none' }

export interface LinkBases {
  /** рабочая папка чата или папка документа — от неё модель чаще всего и пишет относительные ссылки */
  cwd?: string
  /** папки рабочей области */
  folders?: string[]
}

const SEP = String.fromCharCode(92)

function decode(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    // одиночный «%» в имени файла — не кодировка
    return s
  }
}

/** `file:///C:/x` → `C:/x`, `file://сервер/папка` → `//сервер/папка`; не file-адрес — как есть. */
export function fileUrlToPath(href: string): string {
  const m = /^file:(\/*)(.*)$/i.exec(href.trim())
  if (!m) return href
  const rest = m[2] ?? ''
  // ровно две косые и дальше не диск — сначала идёт имя сервера
  if (m[1] === '//' && !/^[A-Za-z]:/.test(rest)) return `//${rest}`
  return rest
}

/** Строка в хвосте ссылки: `#L42`, `#L42-L55`, `#L42C7`, `:42`, `:42:7` (строка и столбец), `:42-55` (диапазон). */
export function splitLine(raw: string): { path: string; line?: number; endLine?: number } {
  const hash = raw.indexOf('#')
  const before = hash >= 0 ? raw.slice(0, hash) : raw
  const frag = hash >= 0 ? raw.slice(hash + 1) : ''
  const f = /^L?(\d+)(?:C\d+)?(?:-L?(\d+))?$/i.exec(frag)
  if (f) return { path: before, line: Number(f[1]), ...(f[2] ? { endLine: Number(f[2]) } : {}) }
  const t = /^(.+?):(\d+)(?:(:|-)(\d+))?$/.exec(before)
  // двоеточие диска (`C:`) стоит перед косой, а не перед числом в конце; одна буква перед «:42» — не файл
  if (t && /[^\\/:]$/.test(t[1]!) && !/^[A-Za-z]$/.test(t[1]!)) {
    return { path: t[1]!, line: Number(t[2]), ...(t[3] === '-' ? { endLine: Number(t[4]) } : {}) }
  }
  return { path: before }
}

const isDriveAbs = (p: string) => /^[A-Za-z]:[\\/]/.test(p)
const isUnc = (p: string) => /^(\\\\|\/\/)[^\\/]/.test(p)

/** Полный путь: с буквой диска или сетевой. Относительный без папки, от которой его считать, никуда не ведёт. */
export const isAbsolutePath = (p: string): boolean => isDriveAbs(p) || isUnc(p)

/** Относительный путь от папки: `.` и `..` разбираются, выше корня диска не поднимаемся. */
function joinRel(base: string, rel: string): string {
  const parts = normalizePath(base).replace(/[\\]+$/, '').split(SEP)
  for (const seg of rel.split(/[\\/]/)) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      if (parts.length > 1) parts.pop()
    } else parts.push(seg)
  }
  return parts.join(SEP)
}

/** Папки над `dir` (не выше корня диска), ближайшая — первой. */
function parents(dir: string, max: number): string[] {
  const out: string[] = []
  const parts = normalizePath(dir).replace(/[\\]+$/, '').split(SEP)
  for (let i = 0; i < max && parts.length > 2; i++) {
    parts.pop()
    out.push(parts.join(SEP))
  }
  return out
}

/**
 * Разобрать адрес ссылки. Веб-адрес — в браузер; путь — список кандидатов: полный путь как есть; путь в стиле Git Bash
 * (`/d/projects/x`) — как путь диска; относительный — от папки чата, от папок рабочей области и от папок над папкой
 * чата (модель пишет ссылки и от корня репозитория, и от корня рабочей области). Чужие схемы (`vscode:` и др.) — никуда.
 */
export function linkTarget(href: string, bases: LinkBases = {}): LinkTarget {
  const raw = href.trim()
  if (!raw || raw.startsWith('#')) return { kind: 'none' }
  if (/^(https?|mailto):/i.test(raw)) return { kind: 'web', url: raw }
  const unwrapped = fileUrlToPath(raw)
  // чужая схема: «буквы:» и дальше не путь диска и не номер строки (`file.ts:42` — файл, а не схема)
  if (/^[a-z][a-z0-9+.-]+:(?!\d+(?:[:-]\d+)?$)/i.test(unwrapped) && !isDriveAbs(unwrapped)) return { kind: 'none' }
  const { path: located, line, endLine } = splitLine(unwrapped)
  const p = decode(located)
  if (!p) return { kind: 'none' }
  const loc = { ...(line ? { line } : {}), ...(endLine ? { endLine } : {}) }
  if (isDriveAbs(p) || isUnc(p)) return { kind: 'file', paths: [normalizePath(p)], ...loc }

  const paths: string[] = []
  const add = (x: string) => {
    if (!paths.some((y) => y.toLowerCase() === x.toLowerCase())) paths.push(x)
  }
  // «/d/projects/x» из Git Bash — диск D
  const msys = /^\/([A-Za-z])\/(.*)$/.exec(p)
  if (msys) add(normalizePath(`${msys[1]!.toUpperCase()}:/${msys[2]}`))
  const roots = [bases.cwd, ...(bases.folders ?? []), ...(bases.cwd ? parents(bases.cwd, 3) : [])].filter((x): x is string => !!x)
  for (const root of roots) add(joinRel(root, p))
  return paths.length ? { kind: 'file', paths, ...loc } : { kind: 'none' }
}

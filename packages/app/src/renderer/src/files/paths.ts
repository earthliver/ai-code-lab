/**
 * Пути в окне (без Node). Windows: разделитель — обратная косая черта, прямые переписываются в обратные, регистр
 * не важен. macOS и Linux: разделитель `/`, обратная косая — обычный символ имени; регистр не важен в macOS (APFS по
 * умолчанию без учёта регистра), важен в Linux. ОС — из `platform.ts`; `pathOps(os)` — те же функции для любой ОС
 * (тесты проверяют обе ветки).
 */
import { os, type OS } from '../platform'

export interface PathOps {
  sep: string
  normalizePath(p: string): string
  basename(p: string): string
  dirname(p: string): string
  joinPath(dir: string, name: string): string
  extOf(p: string): string
  /** ключ для сравнения и словарей: регистр сложен там, где ФС его не различает */
  pathKey(p: string): string
  samePath(a: string, b: string): boolean
  isInside(root: string, p: string): boolean
  isAbsolutePath(p: string): boolean
  relativePath(root: string, p: string): string
  relativeUrlPath(root: string, p: string): string
  resolveRelative(baseDir: string, href: string): string
}

const BS = String.fromCharCode(92)

function extFrom(base: string): string {
  const i = base.lastIndexOf('.')
  return i > 0 ? base.slice(i + 1).toLowerCase() : ''
}

/** Windows — прежний код окна байт в байт. */
function winOps(): PathOps {
  const SEP = BS
  const normalizePath = (p: string) => p.replace(/\//g, SEP)
  const basename = (p: string) => {
    const parts = normalizePath(p).split(SEP).filter(Boolean)
    return parts[parts.length - 1] ?? p
  }
  return {
    sep: SEP,
    normalizePath,
    basename,
    dirname(p) {
      const n = normalizePath(p).replace(/[\\]+$/, '')
      const i = n.lastIndexOf(SEP)
      if (i <= 0) return n
      const d = n.slice(0, i)
      return /^[A-Za-z]:$/.test(d) ? d + SEP : d
    },
    joinPath(dir, name) {
      const d = normalizePath(dir)
      return d.endsWith(SEP) ? d + name : d + SEP + name
    },
    extOf: (p) => extFrom(basename(p)),
    pathKey: (p) => normalizePath(p).toLowerCase(),
    samePath: (a, b) => normalizePath(a).toLowerCase() === normalizePath(b).toLowerCase(),
    isInside(root, p) {
      const r = normalizePath(root).toLowerCase().replace(/[\\]+$/, '')
      const x = normalizePath(p).toLowerCase()
      return x === r || x.startsWith(r + SEP)
    },
    isAbsolutePath: (p) => /^[A-Za-z]:[\\/]/.test(p) || /^[\\/]{2}[^\\/]/.test(p),
    relativePath(root, p) {
      const r = normalizePath(root).replace(/[\\]+$/, '')
      const x = normalizePath(p)
      return r && x.toLowerCase().startsWith(r.toLowerCase() + SEP) ? x.slice(r.length + 1) : p
    },
    relativeUrlPath(root, p) {
      const r = normalizePath(root).replace(/[\\]+$/, '')
      const x = normalizePath(p)
      const rel = x.toLowerCase().startsWith(r.toLowerCase() + SEP) ? x.slice(r.length + 1) : basename(x)
      return rel
        .split(SEP)
        .map((s) => encodeURIComponent(s))
        .join('/')
    },
    resolveRelative(baseDir, href) {
      const parts = normalizePath(baseDir).split(SEP)
      for (const seg of decodeURIComponent(href).split(/[\\/]/)) {
        if (!seg || seg === '.') continue
        if (seg === '..') parts.pop()
        else parts.push(seg)
      }
      return parts.join(SEP)
    },
  }
}

/** macOS и Linux: `/`, корень `/`; `foldCase` — сравнивать без учёта регистра (macOS). */
function posixOps(foldCase: boolean): PathOps {
  const SEP = '/'
  const key = (p: string) => (foldCase ? p.toLowerCase() : p)
  const trim = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p)
  const basename = (p: string) => {
    const parts = p.split(SEP).filter(Boolean)
    return parts[parts.length - 1] ?? p
  }
  const under = (root: string, p: string) => {
    const r = trim(root)
    if (r === SEP) return p.startsWith(SEP) && p.length > 1
    return key(p).startsWith(key(r) + SEP)
  }
  return {
    sep: SEP,
    normalizePath: (p) => p,
    basename,
    dirname(p) {
      const n = trim(p)
      const i = n.lastIndexOf(SEP)
      if (i < 0) return n
      return i === 0 ? SEP : n.slice(0, i)
    },
    joinPath: (dir, name) => (dir.endsWith(SEP) ? dir + name : dir + SEP + name),
    extOf: (p) => extFrom(basename(p)),
    pathKey: key,
    samePath: (a, b) => key(trim(a)) === key(trim(b)),
    isInside: (root, p) => key(trim(p)) === key(trim(root)) || under(root, p),
    isAbsolutePath: (p) => p.startsWith(SEP),
    relativePath(root, p) {
      const r = trim(root)
      if (!r || !under(r, p)) return p
      return r === SEP ? p.slice(1) : p.slice(r.length + 1)
    },
    relativeUrlPath(root, p) {
      const r = trim(root)
      const rel = r && under(r, p) ? (r === SEP ? p.slice(1) : p.slice(r.length + 1)) : basename(p)
      return rel
        .split(SEP)
        .map((s) => encodeURIComponent(s))
        .join('/')
    },
    resolveRelative(baseDir, href) {
      const parts = trim(baseDir).split(SEP)
      for (const seg of decodeURIComponent(href).split(SEP)) {
        if (!seg || seg === '.') continue
        // выше корня не поднимаемся: '/a' + '../../b' → '/b'
        if (seg === '..') {
          if (parts.length > 1 || parts[0] !== '') parts.pop()
        } else parts.push(seg)
      }
      const out = parts.join(SEP)
      return out === '' ? SEP : out
    },
  }
}

const cache = new Map<OS, PathOps>()

export function pathOps(o: OS): PathOps {
  let ops = cache.get(o)
  if (!ops) {
    ops = o === 'win32' ? winOps() : posixOps(o === 'darwin')
    cache.set(o, ops)
  }
  return ops
}

const cur = (): PathOps => pathOps(os())

/** разделитель путей ОС окна */
export const pathSep = (): string => cur().sep
/** корень ФС — запасная папка, пока main не прислал домашнюю: `C:\` в Windows, `/` в остальных */
export const fsRoot = (): string => (os() === 'win32' ? 'C:' + BS : '/')
export const normalizePath = (p: string): string => cur().normalizePath(p)
export const basename = (p: string): string => cur().basename(p)
export const dirname = (p: string): string => cur().dirname(p)
export const joinPath = (dir: string, name: string): string => cur().joinPath(dir, name)
export const extOf = (p: string): string => cur().extOf(p)
export const pathKey = (p: string): string => cur().pathKey(p)
export const samePath = (a: string, b: string): boolean => cur().samePath(a, b)
export const isInside = (root: string, p: string): boolean => cur().isInside(root, p)
export const isAbsolutePath = (p: string): boolean => cur().isAbsolutePath(p)
/** Путь для показа: внутри корня — относительный (в Windows косые любые, регистр не важен), иначе как есть. */
export const relativePath = (root: string, p: string): string => cur().relativePath(root, p)
/** Относительный путь от корня (с прямыми косыми — для URL превью). */
export const relativeUrlPath = (root: string, p: string): string => cur().relativeUrlPath(root, p)
/** Разрешить относительную ссылку (из markdown) относительно папки документа. */
export const resolveRelative = (baseDir: string, href: string): string => cur().resolveRelative(baseDir, href)

/** имя с видимыми символами смены направления письма: ими `.exe` выдают за чужое расширение (F5) */
export function visibleName(s: string): string {
  return s.replace(/[؜‎‏‪-‮⁦-⁩]/g, (c) => `[U+${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}]`)
}

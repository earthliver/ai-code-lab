/**
 * Пути в Node с учётом ОС: ключ для сравнения и «лежит ли внутри». Windows — регистр не важен всегда (как было);
 * macOS — не важен, если том без учёта регистра (APFS по умолчанию; проба один раз на том); Linux — важен.
 *
 * Только для Node (main, утилиты, пакеты): модуль тянет `node:fs` и `node:path`, окну его не импортировать
 * (в окне — `renderer/src/files/paths.ts`).
 */
import { readdirSync, statSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'

const volumeCase = new Map<string, boolean>()

/** Том пути в macOS: `/Volumes/<имя>` или загрузочный `/`. */
function volumeOf(p: string): string {
  return /^\/Volumes\/[^/]+/.exec(p)?.[0] ?? '/'
}

function swapCase(s: string): string {
  return [...s].map((c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase())).join('')
}

/** Проба тома: то же имя с другим регистром даёт тот же файл? Нечего пробовать или ошибка — как APFS по умолчанию. */
function probeVolume(root: string): boolean {
  try {
    const name = readdirSync(root).find((n) => n.toLowerCase() !== n.toUpperCase())
    if (!name) return true
    const a = statSync(join(root, name))
    try {
      const b = statSync(join(root, swapCase(name)))
      return a.ino === b.ino && a.dev === b.dev
    } catch {
      return false
    }
  } catch {
    return true
  }
}

/** Сравнивать путь без учёта регистра? */
export function foldsCase(p: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform === 'win32') return true
  if (platform !== 'darwin') return false
  const vol = volumeOf(p)
  let v = volumeCase.get(vol)
  if (v === undefined) {
    v = probeVolume(vol)
    volumeCase.set(vol, v)
  }
  return v
}

/** Ключ пути для словарей и сравнения: регистр сложен там, где ФС его не различает. Путь не разворачивается. */
export function pathKey(p: string, platform: NodeJS.Platform = process.platform): string {
  return foldsCase(p, platform) ? p.toLowerCase() : p
}

/** Лежит ли путь внутри папки или совпадает с ней (оба — после `resolve`, разделитель ОС, регистр — по тому). */
export function isInsidePath(root: string, p: string): boolean {
  const r = pathKey(resolve(root))
  const x = pathKey(resolve(p))
  if (x === r) return true
  return x.startsWith(r.endsWith(sep) ? r : r + sep)
}

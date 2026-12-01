import { readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join, relative } from 'node:path'
import { createExcluder } from './excludes'

export interface DirEntry {
  name: string
  path: string
  kind: 'file' | 'dir' | 'symlink'
}

/** Содержимое папки без исключённых, папки первыми, сортировка как в проводнике Windows. */
export async function listDir(dir: string, root: string, excludes: string[]): Promise<DirEntry[]> {
  const exclude = createExcluder(excludes)
  const items = await readdir(dir, { withFileTypes: true })
  const out: DirEntry[] = []
  for (const d of items) {
    const path = join(dir, d.name)
    const rel = relative(root, path)
    if (exclude(rel)) continue
    out.push({ name: d.name, path, kind: d.isDirectory() ? 'dir' : d.isSymbolicLink() ? 'symlink' : 'file' })
  }
  const collator = new Intl.Collator('ru', { numeric: true, sensitivity: 'base' })
  return out.sort((a, b) => (a.kind === 'dir') !== (b.kind === 'dir') ? (a.kind === 'dir' ? -1 : 1) : collator.compare(a.name, b.name))
}

export interface IndexedFile {
  path: string
  rel: string
  name: string
}

/**
 * Служебные папки Windows, в которых своих файлов не ищут: AppData профиля — это ~150 тыс. файлов кешей браузеров и
 * программ, без пропуска они съедали потолок индекса, когда рабочая область — весь профиль. Корень обхода не
 * пропускается (папку AppData можно открыть саму), проводник их по-прежнему показывает.
 */
const CRAWL_SKIP = /^(appdata|\$recycle\.bin|system volume information)$/i
/** macOS: то же — корзина, служебные папки томов, медиатеки и ~/Library (кеши и контейнеры приложений) */
const CRAWL_SKIP_MAC = /^(\.trash|\.spotlight-v100|\.fseventsd|\.documentrevisions-v100|.*\.photoslibrary|.*\.musiclibrary)$/i
const HOME_LIBRARY = process.platform === 'darwin' ? join(homedir(), 'Library').toLowerCase() : ''
const skipCrawl = (name: string, path: string) =>
  CRAWL_SKIP.test(name) || (process.platform === 'darwin' && (CRAWL_SKIP_MAC.test(name) || path.toLowerCase() === HOME_LIBRARY))

/**
 * Обход папок для Quick Open и упоминаний через @: только readdir (не трогает содержимое — облачные заглушки OneDrive
 * не скачиваются), с исключениями и потолком числа файлов.
 */
export async function crawl(roots: string[], excludes: string[], limit = 200_000): Promise<{ files: IndexedFile[]; truncated: boolean }> {
  const exclude = createExcluder(excludes)
  const files: IndexedFile[] = []
  for (const root of roots) {
    const prefix = roots.length > 1 ? basename(root) : ''
    const stack = [root]
    while (stack.length) {
      const dir = stack.pop()!
      let items
      try {
        items = await readdir(dir, { withFileTypes: true })
      } catch {
        continue
      }
      for (const d of items) {
        const path = join(dir, d.name)
        const rel = relative(root, path)
        if (exclude(rel)) continue
        if (d.isDirectory()) {
          if (!skipCrawl(d.name, path)) stack.push(path)
        } else if (d.isFile()) {
          files.push({ path, rel: prefix ? join(prefix, rel) : rel, name: d.name })
          if (files.length >= limit) return { files, truncated: true }
        }
      }
    }
  }
  return { files, truncated: false }
}

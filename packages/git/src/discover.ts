import { access, readdir, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { repoRootOf, type RunEnv } from './repo'

/**
 * Папки, в которые не спускаемся при поиске репозиториев: тяжёлые, служебные и облачные
 * (readdir по заглушкам Nextcloud/OneDrive уходит в сеть и висит).
 */
const SKIP = /^(node_modules|\.venv|venv|__pycache__|dist|out|build|target|\.gradle|android|appdata|library|nextcloud\d*|onedrive( - .*)?|\$recycle\.bin|system volume information)$/i

/**
 * Корень репозитория в том же написании, что папка рабочей области. git отдаёт настоящий путь, а в macOS папка часто
 * идёт через ссылку (`/var` → `/private/var`, ссылка на внешний диск): события файлов приходят с путём рабочей области
 * и иначе не находили бы свой репозиторий. Windows — как есть.
 */
async function asGiven(top: string, folder: string): Promise<string> {
  if (process.platform === 'win32') return top
  const given = resolve(folder)
  const real = await realpath(given).catch(() => given)
  if (real === given) return top
  // репозиторий — сама папка или внутри неё
  if (top === real || top.startsWith(real + '/')) return given + top.slice(real.length)
  // папка внутри репозитория: отрезаем от папки тот же хвост
  if (real.startsWith(top + '/')) {
    const tail = real.slice(top.length)
    if (given.endsWith(tail)) return given.slice(0, given.length - tail.length)
  }
  return top
}

/**
 * Репозитории рабочей области: тот, в котором лежит папка, и вложенные на глубину до двух уровней
 * (рабочая область `apps\` — это ~20 отдельных репозиториев). Внутрь найденного репозитория не идём.
 */
export async function findRepos(folders: string[], o: { maxDepth?: number; limit?: number; env?: RunEnv } = {}): Promise<string[]> {
  const maxDepth = o.maxDepth ?? 2
  const limit = o.limit ?? 60
  const out: string[] = []
  const add = (p: string) => {
    const n = resolve(p)
    if (out.length < limit && !out.some((x) => x.toLowerCase() === n.toLowerCase())) out.push(n)
  }
  for (const folder of folders) {
    const own = await repoRootOf(folder, o.env ?? {})
    if (own) add(await asGiven(own, folder))
    const walk = async (dir: string, depth: number): Promise<void> => {
      if (depth > maxDepth || out.length >= limit) return
      let entries
      try {
        entries = await readdir(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const e of entries) {
        if (!e.isDirectory() || e.name.startsWith('.') || SKIP.test(e.name)) continue
        const child = join(dir, e.name)
        // асинхронно: синхронная проверка в main вешает окно, если папка не отвечает
        if (await access(join(child, '.git')).then(() => true, () => false)) add(child)
        else await walk(child, depth + 1)
      }
    }
    await walk(folder, 1)
  }
  return out
}

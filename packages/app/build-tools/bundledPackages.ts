import { mkdirSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import type { Plugin } from 'vite'

const NM = `${sep}node_modules${sep}`

// утилиты (?modulePath: engine-host, history-host…) electron-vite собирает отдельными подсборками с теми же плагинами —
// список цели копится за весь прогон сборки, иначе каждая подсборка перезаписывала бы файл своим
const seen = new Map<string, Set<string>>()

/** Папка пакета по пути модуля: последний node_modules и имя пакета (с областью @scope/name). */
export function packageDirOf(moduleId: string): string | null {
  const id = moduleId.replace(/^\0/, '').split('?')[0]!.replace(/[\\/]/g, sep)
  const at = id.lastIndexOf(NM)
  if (at < 0) return null
  const rest = id.slice(at + NM.length).split(sep)
  const name = rest[0]!.startsWith('@') ? rest.slice(0, 2) : rest.slice(0, 1)
  return id.slice(0, at + NM.length) + name.join(sep)
}

/**
 * Записывает, какие пакеты из node_modules реально попали в бандл цели (main, preload, renderer):
 * packages/app/.licenses/<цель>.json. По этому списку scripts/check-licenses.mjs проверяет лицензии и собирает
 * THIRD_PARTY_NOTICES — проверяется то, что поставляется, а не всё дерево инструментов сборки.
 */
export function bundledPackages(target: string, appDir: string, repoDir: string): Plugin {
  return {
    name: 'ai-code-lab-bundled-packages',
    apply: 'build',
    generateBundle(_options, bundle) {
      const dirs = seen.get(target) ?? new Set<string>()
      seen.set(target, dirs)
      for (const out of Object.values(bundle)) {
        if (out.type !== 'chunk') continue
        for (const id of Object.keys(out.modules)) {
          const dir = packageDirOf(id)
          if (dir) dirs.add(relative(repoDir, dir).split(sep).join('/'))
        }
      }
      const outDir = join(appDir, '.licenses')
      mkdirSync(outDir, { recursive: true })
      writeFileSync(join(outDir, `${target}.json`), JSON.stringify([...dirs].sort(), null, 2) + '\n')
    },
  }
}

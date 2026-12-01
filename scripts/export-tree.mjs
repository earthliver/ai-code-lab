// Состав публичного дерева: файлы рабочего репозитория (git) без исключённых в public-export.json, плюс наложение —
// файлы папки overlay (public/), которые встают в корень. Общий для проверки «без корпоративного» и экспорта.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

export const ROOT = resolve(import.meta.dirname, '..')

/** Настройки экспорта; в самом публичном репозитории файла нет — там публично всё дерево. */
export function exportConfig(root = ROOT) {
  const file = join(root, 'public-export.json')
  const cfg = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
  return { overlay: String(cfg.overlay ?? 'public').replace(/\/+$/, ''), exclude: cfg.exclude ?? [], removed: cfg.removed ?? [] }
}

/** Путь подпадает под список: точное совпадение или папка с «/» в конце. */
export function matchesAny(path, list) {
  return list.some((p) => (p.endsWith('/') ? path.startsWith(p) : path === p))
}

/**
 * Файлы публичного дерева: `[{ path, source }]` — путь в публичном дереве и файл рабочего репозитория.
 * Файл наложения подменяет одноимённый файл дерева (README.md и т.п.).
 */
export function exportFiles(root = ROOT, files = null, cfg = exportConfig(root)) {
  const tracked = files ?? execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean)
  const prefix = `${cfg.overlay}/`
  const out = new Map()
  for (const f of tracked) {
    if (f.startsWith(prefix) || matchesAny(f, cfg.exclude)) continue
    out.set(f, f)
  }
  for (const f of tracked) if (f.startsWith(prefix)) out.set(f.slice(prefix.length), f)
  return [...out].map(([path, source]) => ({ path, source })).sort((a, b) => (a.path < b.path ? -1 : 1))
}

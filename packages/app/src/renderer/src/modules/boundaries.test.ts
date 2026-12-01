// Граница «ядро — модули»: код модуля правится изолированно, только если ядро не тянет его файлы напрямую.
// Ядро говорит с модулями через modules/registry и точки расширения (разделы, вкладки, секции настроек…);
// файлы модуля подключает его вход modules/<id>/index.ts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')

/** Папки кода модулей (относительно renderer/src). */
const MODULE_DIRS = ['selection', 'modules/selection', 'modules/statusLine', 'modules/stats']
/** Общие файлы папки modules — их ядру можно. */
const SHARED = ['modules/registry', 'modules/types', 'modules/index', 'modules/ModuleCard', 'modules/ModuleOff']

/**
 * Файлы ядра, которые тянут код модулей напрямую. Пусто (с 20.11.2026) и должно оставаться пустым: нужна связь —
 * точка расширения ядра (editors/selectionPort, registerSettingsSection, registerChatHeaderAction…).
 */
const NOT_YET: string[] = []

const posix = (p: string) => p.split(sep).join('/')

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.ts$/.test(name)) out.push(p)
  }
  return out
}

const inside = (rel: string, dirs: string[]) => dirs.some((d) => rel === d || rel.startsWith(d + '/'))

/** Импорты файла ядра, ведущие в код модулей. */
function moduleImports(file: string): string[] {
  const src = readFileSync(file, 'utf8')
  const out: string[] = []
  for (const m of src.matchAll(/(?:from|import)\s*\(?\s*'(\.{1,2}\/[^']+)'/g)) {
    const target = posix(relative(ROOT, resolve(dirname(file), m[1]!)))
    if (inside(target, SHARED)) continue
    if (inside(target, MODULE_DIRS)) out.push(target)
  }
  return out
}

test('ядро не импортирует код модулей напрямую (кроме списка NOT_YET)', () => {
  const offenders: string[] = []
  const cleared: string[] = []
  for (const file of walk(ROOT)) {
    const rel = posix(relative(ROOT, file))
    if (inside(rel, MODULE_DIRS) || rel.startsWith('modules/')) continue
    const bad = moduleImports(file)
    if (bad.length && !NOT_YET.includes(rel)) offenders.push(`${rel} → ${bad.join(', ')}`)
    if (!bad.length && NOT_YET.includes(rel)) cleared.push(rel)
  }
  assert.deepEqual(offenders, [], 'ядро тянет код модуля — через точку расширения или вход модуля')
  assert.deepEqual(cleared, [], 'файл больше не тянет код модулей — убрать из NOT_YET')
})

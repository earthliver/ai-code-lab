/**
 * Проверка перевода по исходникам (Node): ключи t()/tp() без перевода и кириллица вне t()/tp().
 * Не переводятся: комментарии, логи (log./console.), строки с пометкой `// i18n-ignore` (на той же или
 * предыдущей строке) — синтаксис поиска по-русски, тексты одновременно на двух языках и т.п.
 *   node --import tsx packages/shared/src/i18n/scan.ts [подстрока пути…]   — отчёт по файлам
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

export const PACKAGES_DIR = resolve(import.meta.dirname, '..', '..', '..')
const CYR = /[А-Яа-яЁё]/

export function sourceFiles(root = PACKAGES_DIR): string[] {
  const out: string[] = []
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n)
      if (n === 'node_modules' || n === 'out' || n === 'fixtures' || n === 'testing') continue
      if (statSync(p).isDirectory()) walk(p)
      else if (/\.(ts|tsx)$/.test(n) && !/\.(test|e2e)\.ts$/.test(n) && !/[\\/]i18n[\\/](en[\\/]|scan\.ts)/.test(p)) out.push(p)
    }
  }
  for (const pkg of readdirSync(root)) {
    const src = join(root, pkg, 'src')
    try {
      if (statSync(src).isDirectory()) walk(src)
    } catch {
      // пакет без src
    }
  }
  return out
}

function unescape(s: string): string {
  return s.replace(/\\(['"`\\])/g, '$1').replace(/\\n/g, '\n').replace(/\\t/g, '\t')
}

/** Строки кода без комментариев (номера строк сохраняются; грубо — «//» внутри строковых литералов не разбираем). */
export function codeLines(src: string): string[] {
  const out: string[] = []
  let inBlock = false
  for (const raw of src.split(/\r?\n/)) {
    let l = raw
    if (inBlock) {
      const end = l.indexOf('*/')
      if (end < 0) {
        out.push('')
        continue
      }
      l = l.slice(end + 2)
      inBlock = false
    }
    l = l.replace(/\/\*.*?\*\//g, '')
    const open = l.indexOf('/*')
    if (open >= 0) {
      inBlock = true
      l = l.slice(0, open)
    }
    // однострочный комментарий: «//» не после «:» (адреса) и не сразу за кавычкой
    out.push(l.replace(/(^|[^:'"`\\])\/\/.*$/, '$1'))
  }
  return out
}

const BT = '`'
const LIT = String.raw`(?:'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"|` + BT + String.raw`((?:\\.|[^\\$` + BT + '])*)' + BT + ')'
const T_KEY = new RegExp(String.raw`(?<![\w.])t\(\s*` + LIT, 'g')
const TP_KEY = new RegExp(String.raw`(?<![\w.])tp\(\s*[^,()]+(?:\([^)]*\))?\s*,\s*` + LIT, 'g')

/** Ключи t('…') и tp(n, '…') — только литералы (шаблон с ${} ключом быть не может). */
export function extractKeys(src: string): string[] {
  const code = codeLines(src).join('\n')
  const keys: string[] = []
  for (const m of code.matchAll(T_KEY)) keys.push(unescape(m[1] ?? m[2] ?? m[3] ?? ''))
  for (const m of code.matchAll(TP_KEY)) keys.push(unescape(m[1] ?? m[2] ?? m[3] ?? ''))
  return keys
}

/** Строки с кириллицей вне t()/tp(), комментариев и логов. */
export function leftovers(src: string): { line: number; text: string }[] {
  const out: { line: number; text: string }[] = []
  const raws = src.split(/\r?\n/) // рабочая копия бывает в CRLF: «\r» на конце мешает отрезать комментарий
  const code = codeLines(src)
  let prevIgnore = false
  for (let i = 0; i < raws.length; i++) {
    const raw = raws[i]!
    const ignore = raw.includes('i18n-ignore')
    const stripped = code[i]!.replace(T_KEY, 't(KEY').replace(TP_KEY, 'tp(n, KEY')
    const isLog = /\b(log|console)\s*(\?\.)?\s*[.(]/.test(stripped)
    if (CYR.test(stripped) && !ignore && !prevIgnore && !isLog) out.push({ line: i + 1, text: raw.trim().slice(0, 160) })
    prevIgnore = ignore && raw.trim().startsWith('//')
  }
  return out
}

export interface ScanReport {
  missing: { file: string; key: string }[]
  leftovers: { file: string; line: number; text: string }[]
}

export function scan(dict: Record<string, string>, filter: string[] = []): ScanReport {
  const report: ScanReport = { missing: [], leftovers: [] }
  for (const f of sourceFiles()) {
    const rel = relative(PACKAGES_DIR, f).replace(/\\/g, '/')
    if (filter.length && !filter.some((x) => rel.includes(x))) continue
    const src = readFileSync(f, 'utf8')
    for (const key of extractKeys(src)) if (!(key in dict)) report.missing.push({ file: rel, key })
    for (const l of leftovers(src)) report.leftovers.push({ file: rel, ...l })
  }
  return report
}

// запуск как скрипта: отчёт по файлам (фильтр — подстроки пути в аргументах)
if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  const { default: EN } = await import('./en')
  const r = scan(EN, process.argv.slice(2))
  const byFile = new Map<string, string[]>()
  for (const m of r.missing) byFile.set(m.file, [...(byFile.get(m.file) ?? []), `  нет перевода: ${JSON.stringify(m.key)}`])
  for (const l of r.leftovers) byFile.set(l.file, [...(byFile.get(l.file) ?? []), `  ${l.line}: ${l.text}`])
  for (const [f, items] of [...byFile.entries()].sort()) console.log(`${f} (${items.length})\n${items.join('\n')}`)
  console.log(`\nбез перевода: ${r.missing.length}, кириллица вне t(): ${r.leftovers.length}`)
}

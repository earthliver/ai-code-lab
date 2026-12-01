// Проверка «без корпоративного»: всё, что уходит наружу. Правила — scripts/corporate-check.mjs (из Throughline).
// Словарь хешей — вне репозитория: AICL_DENYLIST или %USERPROFILE%\.aicodelab-dev\denylist.sha256
// (создаётся scripts/make-denylist.mjs из списка терминов в той же папке).
//   npm run corporate                       — публичное дерево (git без исключённого + public/) и бандл out/
//   ... -- --tree <папка>                    — готовое дерево (клон публичного репо): файлы и авторы коммитов
//   ... -- --installed <папка>               — установленное приложение (release/win-unpacked): файлы и app.asar
//   ... -- --file <путь>                     — ещё один файл (проверить саму проверку)
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { extname, join, relative, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { ALLOW_MARK, denylistHits, parseDenylist, patternExempt, patternHits } from './corporate-check.mjs'
import { ROOT, exportFiles } from './export-tree.mjs'

const BINARY = new Set(['.ico', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.woff', '.woff2', '.ttf', '.otf', '.jar', '.zip', '.exe', '.dll', '.pdf', '.wasm'])
const arg = (name) => {
  const i = process.argv.indexOf(name)
  return i > 0 ? process.argv[i + 1] : undefined
}

const listPath = process.env.AICL_DENYLIST || join(homedir(), '.aicodelab-dev', 'denylist.sha256')
const list = existsSync(listPath) ? parseDenylist(readFileSync(listPath, 'utf8')) : null
if (!list) console.warn(`без корпоративного: словаря нет (${listPath}) — проверяются только шаблоны`)

const findings = []
// бандл и установленные файлы — чужой минифицированный код: одно короткое слово там совпадает случайно
const BUILT = { patterns: false, minSingle: 5 }
function scan(file, text, { patterns, minSingle = 0 }) {
  text.split(/\r?\n/).forEach((line, i) => {
    if (line.includes(ALLOW_MARK)) return
    const hits = [...denylistHits(line, list, minSingle), ...(patterns ? patternHits(line) : [])]
    // сам текст строки не печатаем: он может содержать то, что ищем
    for (const h of new Set(hits)) findings.push(`${file}:${i + 1}: ${h}`)
  })
}
const skipFile = (abs) => !existsSync(abs) || BINARY.has(extname(abs).toLowerCase()) || statSync(abs).size > 5_000_000
const walk = (d) => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? (n === '.git' || n === 'node_modules' ? [] : walk(join(d, n))) : [join(d, n)]))

let files = 0
const tree = arg('--tree')
if (tree) {
  const dir = resolve(tree)
  // дерево в git (снимок до коммита, клон) — его файлы и неигнорируемые новые, без out/, node_modules и прочего собранного
  const inGit = existsSync(join(dir, '.git'))
  const list = inGit ? execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: dir, encoding: 'utf8' }).split('\0').filter(Boolean).map((f) => join(dir, f)) : walk(dir)
  for (const f of list) {
    if (skipFile(f)) continue
    const name = relative(dir, f).replaceAll('\\', '/')
    files++
    scan(name, readFileSync(f, 'utf8'), { patterns: !patternExempt(name) })
  }
  // авторы коммитов публичного репозитория — только по словарю (личная почта шаблоном не судится)
  if (existsSync(join(dir, '.git')))
    try {
      scan('git log (автор)', execFileSync('git', ['log', '--format=%an %ae %cn %ce'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }), { patterns: false })
    } catch {
      // коммитов ещё нет
    }
} else {
  for (const { path, source } of exportFiles()) {
    const abs = join(ROOT, source)
    if (skipFile(abs)) continue
    files++
    scan(path, readFileSync(abs, 'utf8'), { patterns: !patternExempt(path) })
  }
  // собранный бандл: только словарь — в чужих библиотеках бывают и GUID, и почты
  const out = join(ROOT, 'packages', 'app', 'out')
  if (existsSync(out)) for (const f of walk(out)) if (!BINARY.has(extname(f).toLowerCase())) scan(relative(ROOT, f), readFileSync(f, 'utf8'), BUILT)
}
const extra = arg('--file')
if (extra) scan(extra, readFileSync(resolve(extra), 'utf8'), { patterns: true })

// установленное приложение: файлы на диске и внутри app.asar
const inst = arg('--installed')
let installed = 0
if (inst) {
  const dir = resolve(inst)
  if (!existsSync(dir)) {
    console.error(`без корпоративного: нет папки ${dir}`)
    process.exit(2)
  }
  const asar = createRequire(import.meta.url)('@electron/asar')
  for (const f of walk(dir)) {
    const ext = extname(f).toLowerCase()
    if (ext === '.asar') {
      for (const entry of asar.listPackage(f, { isPack: false })) {
        const inner = entry.replace(/^[\\/]/, '')
        if (BINARY.has(extname(inner).toLowerCase()) || /\.node$/.test(inner)) continue
        let buf
        try {
          buf = asar.extractFile(f, inner)
        } catch {
          continue // папка
        }
        if (buf.length > 20_000_000) continue
        installed++
        scan(`${relative(dir, f)}!${inner}`, buf.toString('utf8'), BUILT)
      }
      continue
    }
    if (BINARY.has(ext) || ['.pak', '.dat', '.bin', '.node'].includes(ext) || statSync(f).size > 20_000_000) continue
    installed++
    scan(relative(dir, f), readFileSync(f, 'utf8'), BUILT)
  }
}

if (findings.length) {
  console.error(`без корпоративного: найдено ${findings.length}:\n  ${findings.join('\n  ')}`)
  process.exit(1)
}
console.log(`без корпоративного: чисто (${files} файлов${installed ? `, установленных ${installed}` : ''}${list ? `, словарь ${list.hashes.size} терминов` : ''})`)

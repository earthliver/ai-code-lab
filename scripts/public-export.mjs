// Снимок публичного дерева в отдельный репозиторий со своей историей (без родства с рабочим).
//   node scripts/public-export.mjs --dry                                  — список и проверка «без корпоративного», без записи
//   node scripts/public-export.mjs --author "Имя <почта>" [--out <папка>]  — снимок одним коммитом в ../ai-code-lab-public
// Файлы берутся из HEAD рабочего репозитория (не из несохранённых правок): без исключённого в public-export.json, с
// наложением public/ в корень и с THIRD_PARTY_NOTICES.md (собрать заранее: npm run build && npm run licenses). Перед
// коммитом дерево проверяется scripts/check-corporate-free.mjs --tree; нашлось — коммита нет, файлы остаются для разбора.
// Пуш — вручную и только по слову владельца.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { ROOT, exportFiles } from './export-tree.mjs'

const args = process.argv.slice(2)
const arg = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
const DRY = args.includes('--dry')
const OUT = resolve(arg('--out') ?? join(ROOT, '..', 'ai-code-lab-public'))
const AUTHOR = arg('--author') ?? process.env.AICL_PUBLIC_AUTHOR
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

const files = exportFiles()
const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version
const head = git(ROOT, 'rev-parse', '--short', 'HEAD')
const dirty = git(ROOT, 'status', '--porcelain', '--untracked-files=no')
if (dirty) console.warn(`внимание: в рабочем репозитории несохранённые правки — в снимок идёт HEAD ${head}, они не попадут`)
const notices = join(ROOT, 'packages', 'app', '.licenses', 'THIRD_PARTY_NOTICES.md')

if (DRY) {
  console.log(`публичное дерево: ${files.length} файлов из ${head} (версия ${version})${existsSync(notices) ? ' + THIRD_PARTY_NOTICES.md' : ''}`)
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'check-corporate-free.mjs')], { stdio: 'inherit' })
  process.exit(r.status ?? 1)
}

const m = /^\s*(.+?)\s*<([^<>@\s]+@[^<>\s]+)>\s*$/.exec(AUTHOR ?? '')
if (!m) {
  console.error('нужен автор публичного коммита: --author "Имя <почта>" (или AICL_PUBLIC_AUTHOR)')
  process.exit(2)
}
const [, name, email] = m
if (!existsSync(notices)) {
  console.error('нет THIRD_PARTY_NOTICES — сначала npm run build && npm run licenses')
  process.exit(2)
}

// публичный репозиторий: создаётся при первом снимке; несохранённое в нём не затираем
if (!existsSync(join(OUT, '.git'))) {
  mkdirSync(OUT, { recursive: true })
  git(OUT, 'init', '-q', '-b', 'main')
  console.log(`создан репозиторий ${OUT}`)
} else if (spawnSync('git', ['rev-parse', '-q', '--verify', 'HEAD'], { cwd: OUT }).status === 0 && git(OUT, 'status', '--porcelain')) {
  // без коммитов в нём только неудавшийся прошлый снимок — его можно затереть
  console.error(`в ${OUT} есть несохранённые изменения — разберите их до снимка`)
  process.exit(1)
}
git(OUT, 'config', 'user.name', name)
git(OUT, 'config', 'user.email', email)

// дерево заново: всё, кроме .git, убирается, затем файлы снимка из HEAD рабочего репозитория
for (const n of readdirSync(OUT)) if (n !== '.git') rmSync(join(OUT, n), { recursive: true, force: true })
for (const { path, source } of files) {
  const dest = join(OUT, path)
  mkdirSync(dirname(dest), { recursive: true })
  writeFileSync(dest, execFileSync('git', ['show', `HEAD:${source}`], { cwd: ROOT, maxBuffer: 256 * 1024 * 1024 }))
}
writeFileSync(join(OUT, 'THIRD_PARTY_NOTICES.md'), readFileSync(notices))

const check = spawnSync(process.execPath, [join(ROOT, 'scripts', 'check-corporate-free.mjs'), '--tree', OUT], { stdio: 'inherit' })
if (check.status !== 0) {
  console.error(`снимок НЕ закоммичен: проверка «без корпоративного» нашла совпадения. Файлы — в ${OUT}`)
  process.exit(1)
}

git(OUT, 'add', '-A')
if (!git(OUT, 'status', '--porcelain')) {
  console.log('изменений с прошлого снимка нет — коммит не нужен')
  process.exit(0)
}
const env = { ...process.env, GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email }
execFileSync('git', ['commit', '-q', '--no-verify', '-m', `AI Code Lab ${version}`], { cwd: OUT, env, stdio: 'inherit' })
console.log(`снимок: ${git(OUT, 'log', '--oneline', '-1')} — ${files.length + 1} файлов в ${OUT}. Пуш — вручную, по слову владельца.`)

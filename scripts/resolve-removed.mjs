// После `git merge upstream/main`: конфликты в файлах, которые в публичной сборке удалены навсегда (removed в
// public-export.json: убранные здесь разделы и инструменты), разрешаются удалением. Остальные
// конфликты печатаются — их разбирают руками.
//   node scripts/resolve-removed.mjs
import { execFileSync } from 'node:child_process'
import { ROOT, exportConfig, matchesAny } from './export-tree.mjs'

const git = (...a) => execFileSync('git', a, { cwd: ROOT, encoding: 'utf8' }).trim()
const { removed } = exportConfig()
const conflicted = git('diff', '--name-only', '--diff-filter=U').split('\n').filter(Boolean)
const drop = conflicted.filter((p) => matchesAny(p, removed))
const rest = conflicted.filter((p) => !matchesAny(p, removed))
for (const p of drop) git('rm', '-q', '--', p)
// новые файлы upstream в удалённых папках (без конфликта) — тоже убрать
const added = git('diff', '--cached', '--name-only', '--diff-filter=A').split('\n').filter((p) => p && matchesAny(p, removed))
for (const p of added) git('rm', '-q', '-f', '--', p)
console.log(`удалено как removed: ${drop.length + added.length}`)
if (rest.length) {
  console.log(`разобрать руками (${rest.length}):\n  ${rest.join('\n  ')}`)
  process.exitCode = 1
}

// Словарь хешей для проверки «без корпоративного» из списка терминов (по одному в строке, # — комментарий).
// Список терминов и словарь лежат ВНЕ репозитория (%USERPROFILE%\.aicodelab-dev); в репозиторий не попадают.
//   node scripts/make-denylist.mjs <термины.txt> <словарь.sha256>
// Соль сохраняется из существующего словаря, иначе создаётся новая.
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { hashTerm, normalizeTerm, parseDenylist } from './corporate-check.mjs'

const [termsFile, outFile] = process.argv.slice(2)
if (!termsFile || !outFile) {
  console.error('использование: node scripts/make-denylist.mjs <термины.txt> <словарь.sha256>')
  process.exit(2)
}
const salt = existsSync(outFile) ? parseDenylist(readFileSync(outFile, 'utf8')).salt : randomBytes(16).toString('hex')
const hashes = new Set()
let skipped = 0
for (const raw of readFileSync(termsFile, 'utf8').split(/\r?\n/)) {
  const line = raw.trim()
  if (!line || line.startsWith('#')) continue
  const term = normalizeTerm(line)
  if (!term) {
    skipped++
    continue
  }
  hashes.add(hashTerm(salt, term))
}
mkdirSync(dirname(outFile), { recursive: true })
writeFileSync(outFile, [`salt:${salt}`, ...[...hashes].sort()].join('\n') + '\n')
console.log(`словарь: ${hashes.size} терминов${skipped ? `, пропущено ${skipped} (больше трёх слов или пусто)` : ''} → ${outFile}`)

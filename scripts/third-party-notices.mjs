// THIRD_PARTY_NOTICES для поставки: тексты лицензий JS-пакетов бандла и ресурсов рядом с app.asar (собирает
// scripts/check-licenses.mjs в packages/app/.licenses) + Chromium. Кладётся в packages/app/build/THIRD_PARTY_NOTICES.txt —
// electron-builder копирует его рядом с app.asar.
//   node scripts/third-party-notices.mjs   (после npm run build && node scripts/check-licenses.mjs)
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
const js = join(ROOT, 'packages', 'app', '.licenses', 'THIRD_PARTY_NOTICES.md')
if (!existsSync(js)) {
  console.error('нет packages/app/.licenses/THIRD_PARTY_NOTICES.md — сначала npm run build && node scripts/check-licenses.mjs')
  process.exit(2)
}
const out = [
  'AI Code Lab — third-party components / сторонние компоненты',
  '',
  readFileSync(js, 'utf8').replace(/^# Third-party notices\s*/, ''),
  '',
  '## Chromium',
  '',
  'Electron includes Chromium and its components; their licenses are in LICENSES.chromium.html next to AICodeLab.exe.',
  '',
]
mkdirSync(join(ROOT, 'packages', 'app', 'build'), { recursive: true })
writeFileSync(join(ROOT, 'packages', 'app', 'build', 'THIRD_PARTY_NOTICES.txt'), out.join('\n'))
console.log('THIRD_PARTY_NOTICES: packages/app/build/THIRD_PARTY_NOTICES.txt')

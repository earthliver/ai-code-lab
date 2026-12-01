// Снимки экрана для «Справка → Руководство» на двух языках: собирает out/ и снимает RU и EN сценарием
// e2e/guide-shots.ts (снимки — в help/public/img).
//   npm run guide:shots              — все снимки
//   npm run guide:shots -- --only chat-feed,stats
import { spawnSync } from 'node:child_process'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const app = join(root, 'packages', 'app')
const extra = process.argv.slice(2)
const base = { ...process.env }
// из терминала VS Code и установленного приложения наследуются переменные, которые сбивают сборку и язык окна
delete base.ELECTRON_RUN_AS_NODE
delete base.EFPAT_LANG

function run(cmd, args, cwd, env) {
  const r = spawnSync(cmd, args, { cwd, env, stdio: 'inherit', shell: true })
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}: код ${r.status}`)
}

run('npx', ['electron-vite', 'build'], app, base)
for (const lang of ['ru', 'en']) run('node', ['--import', 'tsx', 'e2e/guide-shots.ts', '--lang', lang, ...extra], root, lang === 'en' ? { ...base, EFPAT_LANG: 'en' } : base)

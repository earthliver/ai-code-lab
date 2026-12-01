// Запуск собранного приложения (out/) с отладочным портом CDP и временной папкой данных.
//   node scripts/run-debug.mjs [--real-data] [--real-claude] [--port 9334] [папка]
// По умолчанию EFPAT_DATA_DIR = .tmp/data (рабочие настройки и индекс не трогаются).
// macOS: и папка Claude Code временная (.tmp/data/claude) — вход Claude Code там в Связке ключей, проверки его не трогают;
// настоящий ~/.claude — только с --real-claude.
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const args = process.argv.slice(2)
const port = args.includes('--port') ? args[args.indexOf('--port') + 1] : '9334'
const env = { ...process.env, EFPAT_LOG_STDOUT: '1', EFPAT_NO_THROTTLE: '1' }
// из терминала VS Code приходит ELECTRON_RUN_AS_NODE=1 — с ним electron.exe работает как голый Node
delete env.ELECTRON_RUN_AS_NODE
for (const k of Object.keys(env)) if (k.startsWith('VSCODE_')) delete env[k]
if (!args.includes('--real-data')) {
  env.EFPAT_DATA_DIR = join(root, '.tmp', 'data')
  mkdirSync(env.EFPAT_DATA_DIR, { recursive: true })
}
if (process.platform === 'darwin' && !args.includes('--real-claude') && !env.CLAUDE_CONFIG_DIR) {
  const claudeDir = join(root, '.tmp', 'data', 'claude')
  mkdirSync(claudeDir, { recursive: true })
  env.EFPAT_CLAUDE_DIR = env.CLAUDE_CONFIG_DIR = claudeDir
}
// путь к Electron — из пакета: electron.exe в Windows, Electron.app/Contents/MacOS/Electron в macOS
const electron = createRequire(import.meta.url)('electron')
// папка рабочей области — как у e2e (аргумент после пути приложения)
const folders = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--port').map((a) => resolve(a))
const child = spawn(electron, [join(root, 'packages', 'app'), ...folders, `--remote-debugging-port=${port}`], {
  env,
  stdio: 'inherit',
})
child.on('exit', (code) => process.exit(code ?? 0))

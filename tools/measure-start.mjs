// Замер запуска собранного приложения: от старта exe до отрисованной оболочки (панель действий в окне).
//   node tools/measure-start.mjs [путь к AICodeLab.exe или к исполняемому файлу .app] [раз=3]
// Данные — во временной .tmp/data-packed (рабочие настройки и индекс не трогаются). После замера окно
// закрывается штатно (app.quit), затем проверяется, что не осталось процессов приложения.
import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const MAC = process.platform === 'darwin'
const exe =
  process.argv[2] ??
  (MAC
    ? join(root, 'release', `mac-${process.arch}`, 'AI Code Lab.app', 'Contents', 'MacOS', 'AI Code Lab')
    : join(root, 'release', 'win-unpacked', 'AICodeLab.exe'))
const runs = Number(process.argv[3] ?? 3)
const PORT = 9335
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function evalInPage(expr) {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
  const page = list.find((t) => t.type === 'page' && t.url.startsWith('app:'))
  if (!page) return undefined
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((ok, fail) => ((ws.onopen = ok), (ws.onerror = fail)))
  const res = await new Promise((ok) => {
    ws.onmessage = (m) => ok(JSON.parse(m.data))
    ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true, awaitPromise: true } }))
  })
  ws.close()
  return res.result?.result?.value
}

function appProcesses() {
  if (MAC) {
    // процессы из папки этого .app (главный, помощники, claude) — по пути
    const app = exe.slice(0, exe.indexOf('.app/') + 4)
    try {
      return execFileSync('/usr/bin/pgrep', ['-f', app], { encoding: 'utf8' }).split('\n').filter(Boolean).length
    } catch {
      return 0
    }
  }
  const out = execFileSync('tasklist', ['/FO', 'CSV', '/NH'], { encoding: 'utf8' })
  return out.split(/\r?\n/).filter((l) => /^"AICodeLab\.exe"/i.test(l)).length
}

const env = { ...process.env, EFPAT_DATA_DIR: join(root, '.tmp', 'data-packed') }
delete env.ELECTRON_RUN_AS_NODE
for (const k of Object.keys(env)) if (k.startsWith('VSCODE_')) delete env[k]
mkdirSync(env.EFPAT_DATA_DIR, { recursive: true })
// macOS: и папка Claude Code временная — вход Claude Code там в Связке ключей, замер его не трогает
if (MAC) {
  env.EFPAT_CLAUDE_DIR = env.CLAUDE_CONFIG_DIR = join(env.EFPAT_DATA_DIR, 'claude')
  mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true })
}

const times = []
for (let i = 0; i < runs; i++) {
  const t0 = Date.now()
  const child = spawn(exe, [`--remote-debugging-port=${PORT}`], { env, stdio: 'ignore' })
  let ms = null
  for (let k = 0; k < 400 && ms === null; k++) {
    await sleep(25)
    try {
      if (await evalInPage("!!document.querySelector('.activitybar')")) ms = Date.now() - t0
    } catch {
      // порт ещё не открыт
    }
  }
  times.push(ms)
  await sleep(1500)
  await evalInPage("window.efpat.invoke('app.quit'), 1").catch(() => undefined)
  await new Promise((ok) => child.once('exit', ok))
  for (let k = 0; k < 40 && appProcesses(); k++) await sleep(250)
  console.log(`запуск ${i + 1}: оболочка через ${ms ?? '—'} мс, процессов приложения после выхода: ${appProcesses()}`)
}
const ok = times.filter((t) => t !== null)
console.log(`медиана: ${ok.sort((a, b) => a - b)[Math.floor(ok.length / 2)]} мс`)

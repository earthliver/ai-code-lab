// Снимки оформления для разбора дизайна: стиль × светлая/тёмная × сцена, JPEG в размере окна (CSS-пиксели).
// Окно — собранное приложение с портом CDP: node scripts/run-debug.mjs (временная папка данных).
//
//   node tools/design-shots.mjs --out .tmp/design-shots/before [--styles modern,dossier] [--kinds light,dark]
//                               [--scenes transcript,code,welcome,palette,settings,lab,labdocs] [--quality 85]
//
// Сцены не показывают рабочую переписку: транскрипт — тестовая сессия песочницы C:\tmp\efpat-sandbox,
// рабочая область и файл — сам репозиторий приложения.
// Порт: CDP_PORT (по умолчанию 9334). Стиль и тема меняются через settings.update — как из настроек.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const PORT = Number(process.env.CDP_PORT ?? 9334)
const ROOT = resolve(import.meta.dirname, '..').replace(/\\/g, '/')
const SANDBOX_SESSION = 'claude:76857b71-3283-4206-9d13-1bf3db8816e7'
const CODE_FILE = `${ROOT}/packages/git/src/run.ts`

const args = process.argv.slice(2)
const opt = (name, def) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : def)
const out = resolve(opt('out', '.tmp/design-shots'))
const styles = opt('styles', 'modern,dossier').split(',')
const kinds = opt('kinds', 'light,dark').split(',')
const scenes = opt('scenes', 'transcript,code,welcome,palette,settings').split(',')
const quality = Number(opt('quality', '85'))

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function connect() {
  const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
  const page = list.find((t) => t.type === 'page' && /^(app:|http:\/\/localhost)/.test(t.url)) ?? list.find((t) => t.type === 'page')
  if (!page) throw new Error('Нет окна приложения на порту ' + PORT)
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((res, rej) => {
    ws.onopen = res
    ws.onerror = rej
  })
  let id = 0
  const pending = new Map()
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data)
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg)
      pending.delete(msg.id)
    }
  }
  const send = (method, params = {}) =>
    new Promise((res) => {
      id += 1
      pending.set(id, res)
      ws.send(JSON.stringify({ id, method, params }))
    })
  return { ws, send }
}

const { ws, send } = await connect()
await send('Runtime.enable')
await send('Page.enable')

async function evaluate(expr) {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })
  if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text)
  return r.result?.result?.value
}

async function waitFor(expr, ms = 20000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await evaluate(`(() => { try { return !!(${expr}) } catch { return false } })()`)) return true
    await sleep(200)
  }
  throw new Error('Не дождался: ' + expr)
}

/** Клавиша по event.code — так её ловит keybindings.ts (работает и в русской раскладке). */
async function press(code, key, vk, mods = []) {
  const bit = { alt: 1, ctrl: 2, meta: 4, shift: 8 }
  const modifiers = mods.reduce((m, x) => m | (bit[x] ?? 0), 0)
  const base = { modifiers, windowsVirtualKeyCode: vk, code, key }
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
}

// элементы ищем внутри активной вкладки: dockview держит неактивные вкладки в DOM
const ACTIVE = `__efpatDebug.dock().activePanel?.view?.content?.element`

async function secondary(visible) {
  const now = await evaluate(`!!document.querySelector('.sidebar.secondary')`)
  if (now !== visible) await press('KeyB', 'b', 66, ['ctrl', 'alt'])
  await waitFor(`!!document.querySelector('.sidebar.secondary') === ${visible}`)
}

async function explorer() {
  // первый значок панели действий — «Проводник»; открыть, если боковая панель скрыта или на другом виде
  await evaluate(`(() => {
    const first = document.querySelector('.activitybar-top .activity-item')
    const open = document.querySelector('.sidebar:not(.secondary)')
    if (!open || !first.classList.contains('active')) first.click()
  })()`)
  await waitFor(`document.querySelector('.activitybar-top .activity-item')?.classList.contains('active') && document.querySelector('.sidebar:not(.secondary)')`)
}

async function fresh() {
  await press('Escape', 'Escape', 27)
  // кольцо фокуса с прошлых нажатий клавиш на снимке не нужно
  await evaluate(`document.activeElement?.blur()`)
  await evaluate(`__efpatDebug.dock().clear()`)
  await sleep(150)
}

const SCENE = {
  async transcript() {
    await fresh()
    await explorer()
    await evaluate(`__efpatDebug.open('transcript', { key: '${SANDBOX_SESSION}', title: 'Песочница: правки, вопросы и план' })`)
    await waitFor(`${ACTIVE}?.querySelectorAll('.tool-card').length > 3`, 40000)
    await secondary(true)
    await sleep(900)
  },
  async code() {
    await fresh()
    await secondary(false)
    await explorer()
    await evaluate(`__efpatDebug.open('file', { path: '${CODE_FILE}' })`)
    await waitFor(`${ACTIVE}?.querySelectorAll('.view-line').length > 10`, 30000)
    await sleep(700)
  },
  async welcome() {
    await fresh()
    await secondary(false)
    await explorer()
    await evaluate(`__efpatDebug.open('welcome', {})`)
    await waitFor(`${ACTIVE}?.querySelector('.welcome-logo')?.complete`)
    await sleep(400)
  },
  // палитра команд над кодом: всплывающие окна, строки списка, клавиши
  async palette() {
    await SCENE.code()
    await press('KeyP', 'p', 80, ['ctrl', 'shift'])
    await waitFor(`document.querySelectorAll('.qi-row').length > 3`)
    await sleep(400)
  },
  // раздел «Агенты»: панель слева, конструктор агента из шаблона, инспектор блока модели
  async lab() {
    await fresh()
    await secondary(false)
    await evaluate(`(() => {
      const item = [...document.querySelectorAll('.activitybar .activity-item')].find((b) => /Агенты|Agents/.test(b.title))
      if (!item.classList.contains('active') || !document.querySelector('.lab-view')) item.click()
    })()`)
    await waitFor(`document.querySelector('.lab-view')`)
    const agent = await evaluate(`(async () => {
      const name = 'Пример: вопрос по Jira'
      const list = await __efpatDebug.labCall('lab.agents.list')
      const a = list.find((x) => x.name === name) ?? (await __efpatDebug.labCall('lab.agents.create', { name, templateId: 'jira-question' }))
      return { id: a.id, name }
    })()`)
    await evaluate(`__efpatDebug.open('lab-agent', ${JSON.stringify({ agentId: agent.id, name: agent.name })})`)
    await waitFor(`${ACTIVE}?.querySelectorAll('.lab-node').length >= 3`, 30000)
    await evaluate(
      `[...${ACTIVE}.querySelectorAll('.lab-node')].find((n) => n.querySelector('.lab-node-kind, .lab-node-title') && /модел|model|агент|agent/i.test(n.textContent))?.click()`,
    )
    await waitFor(`${ACTIVE}?.querySelector('.lab-inspector select, .lab-inspector textarea')`)
    await evaluate(`document.activeElement?.blur()`)
    await sleep(900)
  },
  async labdocs() {
    await fresh()
    await secondary(false)
    await evaluate(`__efpatDebug.open('lab-docs', {})`)
    await waitFor(`${ACTIVE}?.querySelector('.lab-docs')`)
    await sleep(500)
  },
  async settings() {
    await fresh()
    await secondary(false)
    await evaluate(`__efpatDebug.open('settings', {})`)
    await waitFor(`${ACTIVE}?.querySelector('select')`)
    await sleep(400)
  },
}

async function shot(file) {
  const dpr = await evaluate('devicePixelRatio')
  const { cssLayoutViewport: v } = (await send('Page.getLayoutMetrics')).result
  const r = await send('Page.captureScreenshot', {
    format: 'jpeg',
    quality,
    clip: { x: 0, y: 0, width: v.clientWidth, height: v.clientHeight, scale: 1 / dpr },
  })
  writeFileSync(file, Buffer.from(r.result.data, 'base64'))
}

mkdirSync(out, { recursive: true })
// рабочая область — сам репозиторий: в проводнике и Git нет чужих данных
const ws0 = await evaluate(`window.efpat.invoke('workspace.current')`)
if (!ws0?.folders?.some((f) => f.replace(/\\/g, '/').toLowerCase() === ROOT.toLowerCase())) {
  await evaluate(`window.efpat.invoke('workspace.open', { folders: ['${ROOT}'] })`)
  await sleep(2500)
}
await waitFor(`window.__efpatDebug && __efpatDebug.dock()`)

for (const style of styles) {
  for (const kind of kinds) {
    await evaluate(`window.efpat.invoke('settings.update', { style: '${style}', theme: '${kind}' })`)
    await waitFor(`document.documentElement.dataset.style === '${style}' && document.documentElement.dataset.theme === '${kind}'`)
    await evaluate('document.fonts.ready.then(() => true)')
    for (const scene of scenes) {
      try {
        await SCENE[scene]()
        await evaluate('document.fonts.ready.then(() => true)')
        const file = join(out, `${style}-${kind}-${scene}.jpg`)
        await shot(file)
        console.log('saved', file)
      } catch (e) {
        console.log(`! ${style}-${kind}-${scene}: ${e.message}`)
      }
    }
  }
}
await press('Escape', 'Escape', 27)
ws.close()

// Осмотр окна AI Code Lab по протоколу DevTools (без Playwright: в Node 24 есть WebSocket).
// Приложение запускать с отладочным портом: electron . --remote-debugging-port=9334
// (scripts/run-debug.ps1 делает это с временной папкой данных).
//
//   node tools/cdp.mjs eval "<js>"            — выполнить в окне, вывести результат
//   node tools/cdp.mjs shot out.png           — снимок окна
//   node tools/cdp.mjs evalshot out.png "<js>" — выполнить и снять за одно подключение
//   node tools/cdp.mjs evalfile script.js [out.png] — выполнить JS из файла (и снять, если указан png)
//   node tools/cdp.mjs logs [мс]              — перезагрузить окно и собрать консоль, исключения, нарушения CSP
//   node tools/cdp.mjs net [мс]               — перезагрузить окно и вывести все сетевые адреса
//   node tools/cdp.mjs targets                — список целей отладки
// Порт: CDP_PORT (по умолчанию 9334).
import { writeFileSync } from 'node:fs'

const PORT = Number(process.env.CDP_PORT ?? 9334)

async function targets() {
  return (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
}

async function pageSocket() {
  const list = await targets()
  const page =
    list.find((t) => t.type === 'page' && /^(app:|http:\/\/localhost)/.test(t.url)) ?? list.find((t) => t.type === 'page')
  if (!page) throw new Error('Нет окна приложения на порту ' + PORT)
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.onopen = resolve
    ws.onerror = reject
  })
  let id = 0
  const pending = new Map()
  const events = []
  ws.onmessage = (m) => {
    const msg = JSON.parse(m.data)
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg)
      pending.delete(msg.id)
    } else if (msg.method) events.push(msg)
  }
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      id += 1
      pending.set(id, resolve)
      ws.send(JSON.stringify({ id, method, params }))
    })
  return { ws, send, events }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const [cmd, arg, a2] = process.argv.slice(2)

if (cmd === 'targets') {
  console.log(JSON.stringify((await targets()).map((t) => ({ type: t.type, url: t.url, title: t.title })), null, 2))
  process.exit(0)
}

const { ws, send, events } = await pageSocket()
await send('Runtime.enable')
await send('Page.enable')

const evaluate = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })
  return r.result?.result?.value ?? r.result?.exceptionDetails ?? r
}

if (cmd === 'type') {
  // настоящий ввод текста в элемент с фокусом
  await send('Input.insertText', { text: arg })
  console.log('typed')
} else if (cmd === 'press') {
  // node tools/cdp.mjs press s ctrl  |  press End  |  press F2
  const mods = (a2 ?? '').split('+').filter(Boolean)
  const bit = { alt: 1, ctrl: 2, meta: 4, shift: 8 }
  const modifiers = mods.reduce((m, x) => m | (bit[x] ?? 0), 0)
  const named = { End: 35, Home: 36, Enter: 13, Escape: 27, Tab: 9, F2: 113, Delete: 46, ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39 }
  const vk = named[arg] ?? arg.toUpperCase().charCodeAt(0)
  const code = named[arg] ? arg : /^[a-z]$/i.test(arg) ? `Key${arg.toUpperCase()}` : arg
  const base = { modifiers, windowsVirtualKeyCode: vk, code, key: named[arg] ? arg : arg }
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base })
  console.log('pressed', arg, mods.join('+'))
} else if (cmd === 'evalfile') {
  const { readFileSync } = await import('node:fs')
  console.log(JSON.stringify(await evaluate(readFileSync(arg, 'utf8')), null, 2))
  if (a2) {
    await sleep(400)
    const r = await send('Page.captureScreenshot', { format: 'png' })
    writeFileSync(a2, Buffer.from(r.result.data, 'base64'))
    console.log('saved', a2)
  }
} else if (cmd === 'eval') {
  console.log(JSON.stringify(await evaluate(arg), null, 2))
} else if (cmd === 'shot' || cmd === 'evalshot') {
  if (cmd === 'evalshot') {
    console.log(JSON.stringify(await evaluate(a2), null, 2))
    await sleep(500)
  }
  const r = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(arg, Buffer.from(r.result.data, 'base64'))
  console.log('saved', arg)
} else if (cmd === 'logs' || cmd === 'net') {
  await send('Log.enable')
  await send('Network.enable')
  await send('Page.reload', { ignoreCache: true })
  await sleep(Number(arg ?? 4000))
  if (cmd === 'net') {
    const urls = events.filter((e) => e.method === 'Network.requestWillBeSent').map((e) => e.params.request.url)
    const byScheme = {}
    for (const u of urls) {
      const s = u.split(':')[0]
      byScheme[s] = (byScheme[s] ?? 0) + 1
    }
    console.log(JSON.stringify({ total: urls.length, byScheme, external: urls.filter((u) => /^https?:/.test(u) && !u.startsWith('http://localhost')) }, null, 2))
  } else {
    const out = []
    for (const e of events) {
      if (e.method === 'Runtime.consoleAPICalled')
        out.push(`[console.${e.params.type}] ${e.params.args.map((a) => a.value ?? a.description ?? '').join(' ')}`)
      else if (e.method === 'Runtime.exceptionThrown')
        out.push(`[exception] ${e.params.exceptionDetails.exception?.description ?? e.params.exceptionDetails.text}`)
      else if (e.method === 'Log.entryAdded') out.push(`[log.${e.params.entry.level}/${e.params.entry.source}] ${e.params.entry.text}`)
    }
    console.log(out.length ? out.join('\n') : '(пусто)')
  }
} else {
  console.log('Команды: eval | shot | evalshot | logs | net | targets')
}
ws.close()

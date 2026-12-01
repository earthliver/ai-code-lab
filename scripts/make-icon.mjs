// Значок приложения и картинки интерфейса из исходников packages/app/src/renderer/src/assets/brand
// силами самого Electron (canvas в скрытом окне):
//   brand/icon.png — колба на плашке → build/icon.png (1024) и build/icon.ico — exe, ярлыки, панель задач;
//   brand/logo.png — колба с надписью → assets/logo-light.png и logo-dark.png (светлая надпись) для приветствия и
//   «О программе», и сама колба из него, без надписи → assets/mascot.png (заголовок окна, пустой чат, водяной знак).
//   node scripts/spikes/run-electron.mjs scripts/make-icon.mjs [папка-для-превью]
import { app, BrowserWindow } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const appDir = resolve(import.meta.dirname, '..', 'packages', 'app')
const assets = join(appDir, 'src', 'renderer', 'src', 'assets')
const build = join(appDir, 'build')
const previewDir = process.argv[2]
const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256]
// Разметка brand/logo.png (x0, y0, x1, y1 включительно; новая картинка — перемерить):
// колба левее FLASK_MAX_X; белый «</>» в жидкости — в GLYPH_ZONE; плашка «Powered by» — PILL; тёмная надпись
// «Code Lab» — TEXT (правее «AI»), её цвет INK и яркость самого тёмного пикселя INK_LUM
const FLASK_MAX_X = 548
const GLYPH_ZONE = [250, 540, 480, 665]
const PILL = [578, 547, 1468, 662]
const TEXT = [738, 370, 1490, 520]
const INK = [8, 8, 44]
const INK_LUM = 12

/**
 * Выполняется в окне. Убирает светлую подложку и отдаёт PNG (base64).
 * flood — фон только связанный с краем (плашка значка: внутри неё светлое — белая колба); иначе фон везде (просветы
 * букв, колба внутри). Пиксели фона прозрачны, край в 2 px от них — «цвет в альфу».
 */
async function cutout(src, o) {
  const img = new Image()
  await new Promise((ok, fail) => {
    img.onload = ok
    img.onerror = () => fail(new Error('картинка не читается'))
    img.src = src
  })
  const W = img.width
  const H = img.height
  const c = document.createElement('canvas')
  c.width = W
  c.height = H
  const g = c.getContext('2d')
  g.drawImage(img, 0, 0)
  const data = g.getImageData(0, 0, W, H)
  const p = data.data
  const at = (x, y) => (y * W + x) * 4
  const corners = [at(0, 0), at(W - 1, 0), at(0, H - 1), at(W - 1, H - 1)]
  const bg = [0, 1, 2].map((ch) => Math.round(corners.reduce((a, i) => a + p[i + ch], 0) / 4))
  const dist = (i) => Math.abs(p[i] - bg[0]) + Math.abs(p[i + 1] - bg[1]) + Math.abs(p[i + 2] - bg[2])
  // фон: ближе LO к подложке; край — до HI (сумма модулей по каналам)
  const LO = 12
  const HI = 70
  const orig = new Uint8ClampedArray(p)
  // фон — связные куски цвета подложки. С краем связан — фон всегда; замкнутый (просветы букв, колба над жидкостью) —
  // фон, если не лежит целиком в зоне o.keep (белый «</>» в жидкости и ореол букв на плашке — того же цвета, что фон)
  const clear = new Uint8Array(W * H)
  const label = new Int32Array(W * H).fill(-1)
  const inside = (b, r) => b[0] >= r[0] && b[1] >= r[1] && b[2] <= r[2] && b[3] <= r[3]
  for (let s = 0; s < W * H; s++) {
    if (label[s] !== -1 || dist(s * 4) >= LO) continue
    const comp = []
    const stack = [s]
    label[s] = s
    let edge = false
    let bx0 = W, by0 = H, bx1 = 0, by1 = 0
    while (stack.length) {
      const k = stack.pop()
      comp.push(k)
      const x = k % W
      const y = (k - x) / W
      if (x === 0 || y === 0 || x === W - 1 || y === H - 1) edge = true
      if (x < bx0) bx0 = x
      if (x > bx1) bx1 = x
      if (y < by0) by0 = y
      if (y > by1) by1 = y
      for (const n of [x > 0 ? k - 1 : -1, x < W - 1 ? k + 1 : -1, y > 0 ? k - W : -1, y < H - 1 ? k + W : -1])
        if (n >= 0 && label[n] === -1 && dist(n * 4) < LO) {
          label[n] = s
          stack.push(n)
        }
    }
    const keep = !edge && (o.flood || (o.keep ?? []).some((r) => inside([bx0, by0, bx1, by1], r)))
    if (!keep) for (const k of comp) clear[k] = 1
  }
  // край: в 2 px от прозрачного — доля цвета против подложки
  const near = (k) => {
    const x = k % W
    const y = (k - x) / W
    for (let dy = -2; dy <= 2; dy++)
      for (let dx = -2; dx <= 2; dx++) {
        const xx = x + dx
        const yy = y + dy
        if (xx >= 0 && yy >= 0 && xx < W && yy < H && clear[yy * W + xx]) return true
      }
    return false
  }
  for (let k = 0; k < W * H; k++) {
    const i = k * 4
    if (clear[k]) {
      p[i + 3] = 0
      continue
    }
    const d = dist(i)
    if (d >= HI || !near(k)) continue
    const a = Math.max(0.02, (d - LO) / (HI - LO))
    for (let ch = 0; ch < 3; ch++) p[i + ch] = Math.max(0, Math.min(255, Math.round((p[i + ch] - (1 - a) * bg[ch]) / a)))
    p[i + 3] = Math.round(a * 255)
  }
  // тёмная надпись («Code Lab») — маской по яркости исходника: одним цветом, прозрачность — насколько пиксель темнее
  // подложки. Так у букв нет светлого ореола исходника, а в тёмном варианте они светлые
  if (o.text) {
    const [tx0, ty0, tx1, ty1] = o.text.rect
    const lum = (i) => 0.299 * orig[i] + 0.587 * orig[i + 1] + 0.114 * orig[i + 2]
    const bgLum = 0.299 * bg[0] + 0.587 * bg[1] + 0.114 * bg[2]
    for (let y = ty0; y <= ty1; y++)
      for (let x = tx0; x <= tx1; x++) {
        const i = at(x, y)
        const t = (bgLum - lum(i)) / (bgLum - o.text.inkLum)
        const a = t < 0.03 ? 0 : Math.min(1, t)
        ;[p[i], p[i + 1], p[i + 2]] = o.text.color
        p[i + 3] = Math.round(a * 255)
      }
  }
  g.putImageData(data, 0, 0)
  // рамка по непрозрачному в заданной полосе по x
  const [fx0, fx1] = o.xRange ?? [0, W]
  let x0 = W, y0 = H, x1 = 0, y1 = 0
  for (let y = 0; y < H; y++)
    for (let x = fx0; x < fx1; x++)
      if (p[at(x, y) + 3] > 24) {
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
      }
  const bw = x1 - x0 + 1
  const bh = y1 - y0 + 1
  /** Холст w×h с картинкой по центру (fill — доля большей стороны); уменьшение ступенями — чище на мелких. */
  const render = (w, h, fill) => {
    let cur = c
    let sx = x0, sy = y0, sw = bw, sh = bh
    const scale = Math.min((w * fill) / bw, (h * fill) / bh)
    while (Math.max(sw, sh) > 2 * Math.max(bw, bh) * scale) {
      const half = document.createElement('canvas')
      half.width = Math.ceil(sw / 2)
      half.height = Math.ceil(sh / 2)
      const hg = half.getContext('2d')
      hg.imageSmoothingQuality = 'high'
      hg.drawImage(cur, sx, sy, sw, sh, 0, 0, half.width, half.height)
      cur = half
      sx = 0
      sy = 0
      sw = half.width
      sh = half.height
    }
    const out = document.createElement('canvas')
    out.width = w
    out.height = h
    const og = out.getContext('2d')
    og.imageSmoothingQuality = 'high'
    const dw = bw * scale
    const dh = bh * scale
    og.drawImage(cur, sx, sy, sw, sh, (w - dw) / 2, (h - dh) / 2, dw, dh)
    return out
  }
  const png = (canvas) => canvas.toDataURL('image/png').split(',')[1]
  const result = { box: [x0, y0, bw, bh], out: {} }
  for (const [name, w, h, fill] of o.outputs) result.out[name] = png(render(w, h ?? Math.round((w * bh) / bw), fill))
  if (o.preview) {
    // превью: размеры на тёмном, светлом и синем фоне
    const sizes = o.preview
    const sheet = document.createElement('canvas')
    sheet.width = 40 + sizes.reduce((a, s) => a + s + 16, 0)
    sheet.height = 3 * 280
    const sg = sheet.getContext('2d')
    ;['#1f1f1f', '#f3f3f3', '#2b5797'].forEach((col, row) => {
      sg.fillStyle = col
      sg.fillRect(0, row * 280, sheet.width, 280)
      let x = 20
      for (const s of sizes) {
        sg.drawImage(render(s, s, o.outputs[0][3]), x, row * 280 + 140 - s / 2)
        x += s + 16
      }
    })
    result.preview = png(sheet)
  }
  return result
}

/** ICO из набора PNG (Vista+ допускает PNG внутри ICO). */
function ico(pngs) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(pngs.length, 4)
  const entries = []
  let offset = 6 + 16 * pngs.length
  for (const { size, data } of pngs) {
    const e = Buffer.alloc(16)
    e.writeUInt8(size >= 256 ? 0 : size, 0)
    e.writeUInt8(size >= 256 ? 0 : size, 1)
    e.writeUInt8(0, 2)
    e.writeUInt8(0, 3)
    e.writeUInt16LE(1, 4)
    e.writeUInt16LE(32, 6)
    e.writeUInt32LE(data.length, 8)
    e.writeUInt32LE(offset, 12)
    offset += data.length
    entries.push(e)
  }
  return Buffer.concat([header, ...entries, ...pngs.map((p) => p.data)])
}

app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  const dataUrl = (name) => `data:image/png;base64,${readFileSync(join(assets, 'brand', name)).toString('base64')}`
  const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } })
  await win.loadURL('about:blank')
  const run = (name, o) => win.webContents.executeJavaScript(`(${cutout.toString()})(${JSON.stringify(dataUrl(name))}, ${JSON.stringify(o)})`)
  // плашка заполняет 90 % холста — как у значков Windows 11 на плашке
  const icon = await run('icon.png', {
    flood: true,
    outputs: [['big', 1024, 1024, 0.9], ...ICO_SIZES.map((s) => [String(s), s, s, 0.9])],
    preview: previewDir ? ICO_SIZES : undefined,
  })
  const logoOut = [['logo', 1200, null, 1]]
  const logo = { keep: [GLYPH_ZONE, PILL], outputs: logoOut }
  const light = await run('logo.png', { ...logo, text: { rect: TEXT, inkLum: INK_LUM, color: INK } })
  const dark = await run('logo.png', { ...logo, text: { rect: TEXT, inkLum: INK_LUM, color: [236, 238, 248] } })
  const flask = await run('logo.png', { keep: [GLYPH_ZONE], outputs: [['mascot', 256, 256, 0.96]], xRange: [0, FLASK_MAX_X] })
  win.destroy()
  const buf = (b64) => Buffer.from(b64, 'base64')
  writeFileSync(join(build, 'icon.png'), buf(icon.out.big))
  writeFileSync(join(build, 'icon.ico'), ico(ICO_SIZES.map((size) => ({ size, data: buf(icon.out[String(size)]) }))))
  writeFileSync(join(assets, 'logo-light.png'), buf(light.out.logo))
  writeFileSync(join(assets, 'logo-dark.png'), buf(dark.out.logo))
  writeFileSync(join(assets, 'mascot.png'), buf(flask.out.mascot))
  if (previewDir) writeFileSync(join(previewDir, 'icon-preview.png'), buf(icon.preview))
  console.log(`плашка ${icon.box.join(' ')}, логотип ${light.box.join(' ')}, колба ${flask.box.join(' ')}`)
  console.log('→ build/icon.png, build/icon.ico, assets/logo-light.png, logo-dark.png, mascot.png')
  app.quit()
})

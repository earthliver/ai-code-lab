import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { placeBeside, placeTip, tipText } from './tooltipPlace'

const VIEW = { width: 1200, height: 800 }
const TIP = { width: 200, height: 30 }

test('подсказка небольшого элемента — под ним по центру', () => {
  const p = placeTip({ left: 500, top: 100, width: 24, height: 24 }, TIP, VIEW, { x: 510, y: 110 })
  assert.deepEqual(p, { x: 500 + 12 - 100, y: 100 + 24 + 6 })
})

test('снизу места нет — над элементом (строка состояния)', () => {
  const p = placeTip({ left: 500, top: 778, width: 80, height: 22 }, TIP, VIEW, { x: 520, y: 790 })
  assert.equal(p.y, 778 - 30 - 6)
})

test('у края окна подсказка остаётся в окне целиком', () => {
  const right = placeTip({ left: 1180, top: 100, width: 16, height: 16 }, TIP, VIEW, null)
  assert.equal(right.x, VIEW.width - TIP.width - 8)
  const left = placeTip({ left: 2, top: 100, width: 16, height: 16 }, TIP, VIEW, null)
  assert.equal(left.x, 8)
})

test('крупный элемент (строка списка) — подсказка у указателя, а не посередине строки', () => {
  const row = { left: 0, top: 300, width: 280, height: 40 }
  assert.deepEqual(placeTip(row, TIP, VIEW, { x: 40, y: 310 }), { x: 52, y: 328 })
  // без указателя (фокус с клавиатуры) — как у небольшого: под элементом
  assert.equal(placeTip(row, TIP, VIEW, null).y, 300 + 40 + 6)
  // у нижнего края — над указателем
  assert.equal(placeTip({ ...row, top: 760 }, TIP, VIEW, { x: 40, y: 780 }).y, 780 - 30 - 10)
})

test('подсказка выше окна не рисуется за его краем', () => {
  const p = placeTip({ left: 10, top: 10, width: 20, height: 20 }, { width: 300, height: 900 }, VIEW, null)
  assert.equal(p.y, 8)
})

test('подсказка пункта меню — сбоку от меню на высоте пункта, а не поверх следующих пунктов', () => {
  const item = { left: 810, top: 150, width: 260, height: 24 }
  // меню у правого края окна: справа места нет — слева от меню
  assert.deepEqual(placeBeside({ left: 800, top: 90, width: 280, height: 260 }, item, TIP, VIEW), { x: 800 - 200 - 6, y: 150 })
  // меню слева (шестерёнка): подсказка справа от него
  assert.deepEqual(placeBeside({ left: 10, top: 90, width: 280, height: 260 }, { ...item, left: 20 }, TIP, VIEW), { x: 10 + 280 + 6, y: 150 })
  // меню во всю ширину узкого окна: сбоку места нет — решает обычное правило
  assert.equal(placeBeside({ left: 10, top: 90, width: 380, height: 260 }, item, TIP, { width: 400, height: 800 }), null)
})

test('текст подсказки: пробелы по краям убираются, длинный обрезается с многоточием', () => {
  assert.equal(tipText('  Форк \n'), 'Форк')
  assert.equal(tipText(null), '')
  const long = tipText('я'.repeat(1000), 600)
  assert.equal(long.length, 601)
  assert.ok(long.endsWith('…'))
})

// --- кнопка-значок без подсказки: что она делает, по значку не понять ------------------------------------------------

const ROOT = resolve(import.meta.dirname, '..')

function tsxFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walkable(name) && tsxFiles(p, out)
    else if (name.endsWith('.tsx')) out.push(p)
  }
  return out
}
const walkable = (name: string) => name !== 'node_modules'

/** Открывающие теги `<button …>` файла (в том числе многострочные) с номером строки. */
function buttonTags(src: string): { tag: string; line: number }[] {
  const out: { tag: string; line: number }[] = []
  let i = 0
  while ((i = src.indexOf('<button', i)) !== -1) {
    let depth = 0
    let j = i + 7
    for (; j < src.length; j++) {
      const c = src[j]
      if (c === '{') depth++
      else if (c === '}') depth--
      else if (c === '>' && depth === 0 && src[j - 1] !== '=') break
    }
    out.push({ tag: src.slice(i, j + 1), line: src.slice(0, i).split('\n').length })
    i = j
  }
  return out
}

/** Кнопка-значок без подсказки: нет ни title, ни aria-label, ни переданных свойств (`{...props}`). */
const lacksHint = (tag: string) => /\bicon-btn\b/.test(tag) && !/\btitle=|\baria-label=|\{\.\.\./.test(tag)

test('проверка кнопок-значков отличает кнопку без подсказки', () => {
  const tags = buttonTags(
    [
      '<div>',
      '<button className="icon-btn" onClick={() => go(a > b)}><i /></button>',
      '<button',
      '  className={`icon-btn${on ? " on" : ""}`}',
      '  title={t("Звезда")}',
      '></button>',
      '<button className="btn">Текст</button>',
      // обработчик со стрелкой стоит раньше класса: «>» в нём не должен обрывать разбор
      '<button onClick={() => go()} className="icon-btn"><i /></button>',
      '</div>',
    ].join('\n'),
  )
  assert.equal(tags.length, 4)
  assert.deepEqual(
    tags.map((x) => lacksHint(x.tag)),
    [true, false, false, true],
  )
})

test('у каждой кнопки-значка (icon-btn) есть подсказка: title, aria-label или переданные свойства', () => {
  const missing: string[] = []
  for (const file of tsxFiles(ROOT)) {
    for (const { tag, line } of buttonTags(readFileSync(file, 'utf8'))) {
      if (!lacksHint(tag)) continue
      missing.push(`${relative(ROOT, file).split(sep).join('/')}:${line}`)
    }
  }
  assert.deepEqual(missing, [], 'кнопке-значку нужна подсказка (title): по одному значку не понять, что она делает')
})

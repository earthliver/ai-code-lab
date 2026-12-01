import { test } from 'node:test'
import assert from 'node:assert/strict'
import { restorableState } from './windowState'

const screens = [{ x: 0, y: 0, width: 1707, height: 912 }]
const min = { width: 820, height: 520 }

test('сохранённое окно на экране восстанавливается', () => {
  const s = restorableState({ bounds: { x: 100, y: 50, width: 1500, height: 850 }, maximized: true }, screens, min)
  assert.deepEqual(s, { bounds: { x: 100, y: 50, width: 1500, height: 850 }, maximized: true })
})

test('окно за пределами всех экранов (отключили монитор) — по умолчанию', () => {
  assert.equal(restorableState({ bounds: { x: 2000, y: 100, width: 1200, height: 800 }, maximized: false }, screens, min), null)
  // виден только краешек — тоже по умолчанию
  assert.equal(restorableState({ bounds: { x: 1650, y: 100, width: 1200, height: 800 }, maximized: false }, screens, min), null)
})

test('второй экран слева: отрицательные координаты — нормально', () => {
  const two = [...screens, { x: -1920, y: 0, width: 1920, height: 1040 }]
  assert.ok(restorableState({ bounds: { x: -1800, y: 40, width: 1400, height: 900 }, maximized: false }, two, min))
})

test('мусор в файле и слишком маленький размер', () => {
  assert.equal(restorableState(undefined, screens, min), null)
  assert.equal(restorableState({ bounds: { x: 'a', y: 0, width: 1, height: 1 } }, screens, min), null)
  const s = restorableState({ bounds: { x: 10, y: 10, width: 300, height: 200 } }, screens, min)
  assert.deepEqual(s, { bounds: { x: 10, y: 10, width: 820, height: 520 }, maximized: false })
})

test('заголовок под нижним краем экрана — окно не достать, по умолчанию', () => {
  assert.equal(restorableState({ bounds: { x: 100, y: 900, width: 1200, height: 800 }, maximized: false }, screens, min), null)
})

test('размер не больше самого большого экрана', () => {
  const s = restorableState({ bounds: { x: 0, y: 0, width: 1e15, height: 99999 }, maximized: false }, screens, min)
  assert.deepEqual(s?.bounds, { x: 0, y: 0, width: 1707, height: 912 })
})

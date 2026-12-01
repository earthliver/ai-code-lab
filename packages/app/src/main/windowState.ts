import { join } from 'node:path'
import { readJson, writeJsonAtomic } from './jsonFile'

/**
 * Размер, положение и «развёрнуто на весь экран» главного окна между запусками — `window-state.json` в папке
 * настроек (не в settings.json: окно двигают часто, а каждое изменение настроек рассылается окну и утилитам).
 * Без electron: функции проверяются в node:test (windowState.test.ts), main передаёт сюда экраны и окно.
 */
export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface WindowState {
  bounds: Rect
  maximized: boolean
}

/** Окно достижимо, если полоса заголовка (верхние TITLE пикселей) хотя бы на MIN_GRAB видна на каком-нибудь экране. */
const TITLE = 35
const MIN_GRAB = { width: 200, height: 20 }

const isRect = (r: unknown): r is Rect =>
  !!r && typeof r === 'object' && ['x', 'y', 'width', 'height'].every((k) => Number.isFinite((r as Record<string, unknown>)[k]))

/**
 * Сохранённое состояние, если окно на нём не потеряется: отключили монитор, сменили разрешение — null, и окно
 * откроется по умолчанию. Размер не меньше минимального окна.
 */
export function restorableState(raw: unknown, workAreas: Rect[], min: { width: number; height: number }): WindowState | null {
  const s = raw as Partial<WindowState> | undefined
  if (!s || !isRect(s.bounds)) return null
  // не больше самого большого экрана: подправленный руками файл не даст окно в километр
  const maxW = Math.max(min.width, ...workAreas.map((a) => a.width))
  const maxH = Math.max(min.height, ...workAreas.map((a) => a.height))
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(v)))
  const b = { ...s.bounds, width: clamp(s.bounds.width, min.width, maxW), height: clamp(s.bounds.height, min.height, maxH) }
  const visible = workAreas.some((a) => {
    const w = Math.min(b.x + b.width, a.x + a.width) - Math.max(b.x, a.x)
    const h = Math.min(b.y + TITLE, a.y + a.height) - Math.max(b.y, a.y)
    return w >= MIN_GRAB.width && h >= MIN_GRAB.height
  })
  return visible ? { bounds: b, maximized: s.maximized === true } : null
}

export const windowStateFile = (configDir: string) => join(configDir, 'window-state.json')

export function loadWindowState(configDir: string, workAreas: Rect[], min: { width: number; height: number }): WindowState | null {
  return restorableState(readJson(windowStateFile(configDir)), workAreas, min)
}

export function saveWindowState(configDir: string, state: WindowState): void {
  writeJsonAtomic(windowStateFile(configDir), state)
}

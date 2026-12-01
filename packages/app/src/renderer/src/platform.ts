/**
 * ОС, на которой работает окно. Окно в песочнице и без Node: ОС ставит main в адрес страницы (`index.html?os=darwin`),
 * как и язык. Нет параметра — Windows (так окно вело себя всегда; в тестах node:test `navigator.platform` сказал бы
 * «mac» и на Windows, поэтому на него не опираемся). Тесты переключают ОС `setOS`.
 */
export type OS = 'win32' | 'darwin' | 'linux'

function detect(): OS {
  const g = globalThis as { location?: { search?: string } }
  const v = g.location?.search ? new URLSearchParams(g.location.search).get('os') : null
  return v === 'darwin' || v === 'linux' ? v : 'win32'
}

let current: OS = detect()

export function os(): OS {
  return current
}

export const isMac = (): boolean => current === 'darwin'
export const isWin = (): boolean => current === 'win32'

/** Для тестов; в окне ОС известна при загрузке и не меняется. */
export function setOS(o: OS): void {
  current = o
}

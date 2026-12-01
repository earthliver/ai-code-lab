import { createRequire } from 'node:module'

/**
 * Исполняемый файл Electron из пакета `electron` (его `index.js` отдаёт путь для своей ОС):
 * `dist/electron.exe` в Windows, `dist/Electron.app/Contents/MacOS/Electron` в macOS.
 */
export const ELECTRON: string = createRequire(import.meta.url)('electron')

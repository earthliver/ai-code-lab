/**
 * Платформа main-процесса. Всё, что есть только в одной ОС, — за этими флагами: Windows остаётся как было,
 * macOS получает свои ветки (см. CLAUDE.md, раздел «macOS»).
 */
export const IS_WIN = process.platform === 'win32'
export const IS_MAC = process.platform === 'darwin'

/** Имя исполняемого файла с расширением ОС: `claude.exe` в Windows, `claude` в остальных. */
export function exeName(name: string): string {
  return IS_WIN ? `${name}.exe` : name
}

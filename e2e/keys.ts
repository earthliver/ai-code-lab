/**
 * Клавиши e2e по ОС. Сочетания приложения — `ControlOrMeta+…` Playwright (Ctrl в Windows, ⌘ в macOS). Monaco в macOS
 * переходит в начало и конец документа по ⌘↑ / ⌘↓, а не по Ctrl+Home / Ctrl+End.
 */
const MAC = process.platform === 'darwin'
export const DOC_START = MAC ? 'Meta+ArrowUp' : 'Control+Home'
export const DOC_END = MAC ? 'Meta+ArrowDown' : 'Control+End'

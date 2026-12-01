// Отладочный доступ для сценариев проверки через CDP и e2e (window.__efpatDebug): ядро и модули кладут сюда своё.
const extra: Record<string, unknown> = {}

/** Добавить в window.__efpatDebug (модули — при загрузке, до Workbench.boot). */
export function addDebug(entries: Record<string, unknown>): void {
  Object.assign(extra, entries)
  const w = window as unknown as { __efpatDebug?: Record<string, unknown> }
  if (w.__efpatDebug) Object.assign(w.__efpatDebug, entries)
}

/** Поставить window.__efpatDebug: ядро + всё, что принесли модули. */
export function installDebug(core: Record<string, unknown>): void {
  ;(window as unknown as { __efpatDebug?: Record<string, unknown> }).__efpatDebug = { ...core, ...extra }
}

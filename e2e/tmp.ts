import { rmSync } from 'node:fs'

/**
 * Удалить временную папку теста. Утилиты приложения (движок, история, агенты) выходят через 1,5–2 с после close и до того
 * держат папку рабочей области; 19.10.2026 её держал дольше 6 с уже после выхода приложения чужой процесс (похоже на
 * фоновый git из VS Code — не доказано). Занятая папка остаётся в %TEMP% с предупреждением — тест из-за чужого
 * процесса не падает (EPERM). Прочие ошибки — как раньше.
 */
export function removeTmp(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 300 })
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    if (code !== 'EPERM' && code !== 'EBUSY') throw e
    console.warn(`временная папка занята другим процессом и оставлена: ${dir}`)
  }
}

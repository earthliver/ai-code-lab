// Remote Control (claude.ai/code и приложение Claude на телефоне) — командная строка Claude Code. Agent SDK его не умеет
// (проба 16.11.2026: «/remote-control isn't available in this environment», настройка remoteControlAtStartup моста не
// поднимает), поэтому запускается сам CLI во вкладке терминала. Здесь — только чистые функции (тест — args.test.ts).

/** Имя сессии на claude.ai/code: без управляющих символов, не длиннее 80 знаков. */
export function remoteName(raw: string, fallback = 'Code Lab'): string {
  const name = raw
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
  return name || fallback
}

/** Сервер Remote Control в папке: с телефона или claude.ai/code запускаются сессии в ней (`claude remote-control`). */
export function serverArgs(name: string): string[] {
  return ['remote-control', '--name', remoteName(name)]
}

/** id сессии Claude Code: UUID. Чужое в командную строку не попадает. */
export const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Этот чат — с телефона: та же сессия в интерактивном Claude Code с включённым Remote Control. */
export function chatArgs(nativeId: string, title: string): string[] {
  if (!SESSION_ID.test(nativeId)) throw new Error(`not a session id: ${nativeId.slice(0, 40)}`)
  return ['--resume', nativeId, '--remote-control', remoteName(title)]
}

/** Вкладка терминала сервера — одна на папку: повторный запуск открывает её же. */
export function serverTermId(folder: string): string {
  let h = 5381
  for (const ch of folder.toLowerCase()) h = ((h << 5) + h + ch.charCodeAt(0)) >>> 0
  return `rc-server-${h.toString(36)}`
}

export const chatTermId = (nativeId: string) => `rc-chat-${nativeId}`

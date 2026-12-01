import type { ForgeAdapter } from './adapter'
import type { ForgeEndpoint } from './endpoint'
import { GitHubAdapter } from './github'
import { GitLabAdapter } from './gitlab'
import type { Fetcher } from './http'

export * from './adapter'
export * from './endpoint'
export * from './http'
export { cleanLog } from './normalize'
export { GitLabAdapter } from './gitlab'
export { GitHubAdapter } from './github'

/** Адаптер сервера по виду подключения. */
export function createForgeAdapter(e: ForgeEndpoint, token: string, fetch: Fetcher): ForgeAdapter {
  return e.kind === 'gitlab' ? new GitLabAdapter(e, token, fetch) : new GitHubAdapter(e, token, fetch)
}

import { net } from 'electron'
import { NET_CHECK_HOSTS, type NetCheck } from '@efpat/shared/accounts'
import { t } from '@efpat/shared/i18n'

/** Что спросить у хоста: у API без ключа ответ 401 значит «дошли», 403 «Request not allowed» — «мимо прокси». */
const PATHS: Record<string, string> = {
  'api.anthropic.com': '/v1/models',
  'api.openai.com': '/v1/models',
  'cli-chat-proxy.grok.com': '/v1/models',
}

/**
 * Проверка сети до провайдеров через прокси приложения (тот же net.fetch, что у движка).
 * Без ключей: запрос к API без авторизации — нужен только сам факт ответа.
 */
export async function checkHosts(hosts: string[] = NET_CHECK_HOSTS): Promise<NetCheck[]> {
  const allowed = hosts.filter((h) => NET_CHECK_HOSTS.includes(h))
  return Promise.all(
    allowed.map(async (host): Promise<NetCheck> => {
      const t0 = Date.now()
      try {
        const res = await net.fetch(`https://${host}${PATHS[host] ?? '/'}`, { method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(15_000) })
        const body = res.status === 403 ? await res.text().catch(() => '') : ''
        const ms = Date.now() - t0
        if (res.status === 403 && /request not allowed|unsupported_country|not available in your (country|region)/i.test(body))
          return { host, ok: false, status: 403, ms, message: t('Отказ по региону: запрос идёт мимо прокси') }
        if (res.status === 401) return { host, ok: true, status: 401, ms, message: t('Доступен (без ключа — 401, как и должно быть)') }
        return { host, ok: true, status: res.status, ms, message: t('Доступен, ответ {status}', { status: res.status }) }
      } catch (e) {
        return { host, ok: false, ms: Date.now() - t0, message: t('Недоступен: {error}', { error: (e as Error).message }) }
      }
    }),
  )
}

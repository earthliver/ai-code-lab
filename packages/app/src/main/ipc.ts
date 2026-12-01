import { ipcMain, type BrowserWindow, type WebContents } from 'electron'
import { InvokeSchemas, redactSecrets, type EventMap, type InvokeChannel, type InvokeMap, type IpcResult } from '@efpat/shared'
import { t } from '@efpat/shared/i18n'
import { log } from './log'

type Handler<C extends InvokeChannel> = (req: InvokeMap[C]['req'], sender: WebContents) => InvokeMap[C]['res'] | Promise<InvokeMap[C]['res']>

/**
 * Регистрирует обработчик канала: проверка отправителя (только наше окно), проверка запроса по схеме,
 * ответ в конверте {ok, value} | {ok:false, error} — без стеков и с вычищенными секретами.
 */
export function createIpcRouter(isTrustedUrl: (url: string) => boolean) {
  function handle<C extends InvokeChannel>(channel: C, handler: Handler<C>): void {
    ipcMain.handle(channel, async (event, raw: unknown): Promise<IpcResult<InvokeMap[C]['res']>> => {
      const url = event.senderFrame?.url ?? ''
      if (!isTrustedUrl(url)) {
        log.warn(`IPC ${channel}: отклонён вызов из ${url}`)
        return { ok: false, error: { code: 'FORBIDDEN', message: t('Вызов не из окна приложения') } }
      }
      const parsed = InvokeSchemas[channel].safeParse(raw)
      if (!parsed.success) {
        return { ok: false, error: { code: 'BAD_REQUEST', message: t('Некорректный запрос {channel}: {problem}', { channel, problem: parsed.error.issues[0]?.message ?? '' }) } }
      }
      try {
        const value = await handler(parsed.data as InvokeMap[C]['req'], event.sender)
        return { ok: true, value }
      } catch (err) {
        const e = err as { code?: string; message?: string }
        log.error(`IPC ${channel}: ${redactSecrets(e.message ?? String(err))}`)
        return { ok: false, error: { code: e.code ?? 'INTERNAL', message: redactSecrets(e.message ?? t('Внутренняя ошибка')) } }
      }
    })
  }
  return { handle }
}

export function pushTo<C extends keyof EventMap>(win: BrowserWindow | null | undefined, channel: C, payload: EventMap[C]): void {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
}

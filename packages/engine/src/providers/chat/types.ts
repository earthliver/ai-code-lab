import type { ContentImage, Effort, ErrorCode, ProviderKind, StopReason, TokenUsage } from '@efpat/shared/agent'
import { t } from '@efpat/shared/i18n'

/** Реплика истории чата: провайдеры без своей памяти получают её целиком на каждый ход. */
export interface ChatMessage {
  role: 'user' | 'assistant'
  text: string
  images?: ContentImage[]
}

export interface ChatRequest {
  model: string
  effort?: Effort
  system?: string
  messages: ChatMessage[]
}

export interface ChatSink {
  text(delta: string): void
  thinking(delta: string): void
  notice?(level: 'info' | 'warning', text: string): void
}

export interface ChatResult {
  stop: StopReason
  usage?: TokenUsage
  costUsd?: number
  /** модель, которая ответила (запасная при отказе основной) */
  model?: string
  error?: { code: ErrorCode; message: string }
  /** окно контекста модели — для «контекст N%» */
  contextWindow?: number
}

/** Один ход провайдера без инструментов: история → потоковый ответ. */
export interface ChatBackend {
  readonly provider: ProviderKind
  run(req: ChatRequest, sink: ChatSink, signal: AbortSignal): Promise<ChatResult>
}

export const EMPTY_USAGE: TokenUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

/** Ошибка HTTP провайдера → понятный текст без тела ответа (оно может повторять запрос). */
export function httpProblem(status: number, label: string, body = ''): { code: ErrorCode; message: string } {
  if (status === 401) return { code: 'AUTH_EXPIRED', message: t('{label}: ключ не принят (401). Проверьте ключ в «Аккаунтах».', { label }) }
  if (status === 403 && /request not allowed|unsupported_country|not available in your country/i.test(body))
    return { code: 'GEO_BLOCKED', message: t('{label}: запрос пошёл мимо прокси и отклонён по региону (403). Проверьте прокси в настройках.', { label }) }
  if (status === 403) return { code: 'AUTH_EXPIRED', message: t('{label}: нет доступа (403) — у ключа нет прав на эту модель или организацию.', { label }) }
  if (status === 404) return { code: 'INTERNAL', message: t('{label}: модель или адрес не найдены (404).', { label }) }
  if (status === 429) return { code: 'RATE_LIMITED', message: t('{label}: превышен лимит запросов или расходов (429). Повторите позже.', { label }) }
  if (status === 402) return { code: 'CREDITS_REQUIRED', message: t('{label}: на счёте нет средств (402).', { label }) }
  if (status === 400 || status === 422) return { code: 'INTERNAL', message: t('{label}: запрос отклонён ({status}).', { label, status }) }
  if (status >= 500) return { code: 'INTERNAL', message: t('{label}: ошибка сервера ({status}). Повторите позже.', { label, status }) }
  return { code: 'INTERNAL', message: t('{label}: ошибка {status}.', { label, status }) }
}

import Anthropic from '@anthropic-ai/sdk'
import type { TokenUsage } from '@efpat/shared/agent'
import { contextWindowFor } from '@efpat/shared/statusFormat'
import { ANTHROPIC_FALLBACK, costOf } from '@efpat/shared/prices'
import { lang, t } from '@efpat/shared/i18n'
import type { ChatBackend, ChatRequest, ChatResult, ChatSink } from './types'
import { httpProblem } from './types'

/** Адрес API Anthropic по умолчанию — явно, а не из окружения процесса. */
export const ANTHROPIC_API_URL = 'https://api.anthropic.com'

/** Стоимость хода по ключу: прейскурант @efpat/shared/prices; модели нет в нём — по верхней планке (с запасом). */
export function anthropicCost(model: string, u: TokenUsage): number {
  const known = costOf(model, u)
  if (known !== null) return known
  const p = ANTHROPIC_FALLBACK
  return Math.round(((u.input * p.input + u.output * p.output + u.cacheRead * p.cacheRead + u.cacheWrite * p.cacheWrite) / 1_000_000) * 1e6) / 1e6
}

/** Старшие модели (Opus 5.x, Fable): при отказе по политике сервер сам повторяет запрос на запасной модели. */
const FALLBACK_MODELS = /^claude-(opus-5|fable-5)/
/** Без уровня усилия и адаптивного мышления: Claude 3.x и Haiku 4.5 (Haiku 5.5 принимает оба, усилие по умолчанию — medium). */
const NO_EFFORT = /^claude-3|haiku-4/

/** Принимает ли модель уровень усилия (и адаптивное мышление): нужно и агентам раздела «Агенты». */
export function modelTakesEffort(model: string): boolean {
  return !NO_EFFORT.test(model)
}

// промпт модели — на языке интерфейса (язык процесса задан при старте)
export const ANTHROPIC_SYSTEM =
  lang() === 'en'
    ? 'You are an assistant in the workspace app AI Code Lab. Answer in the user’s language, ' +
      'to the point, using Markdown where it helps (lists, tables, code). You have no access to the files or tools of this computer: ' +
      'if you need a file to answer, ask the user to paste its contents.'
    : 'Ты — помощник в рабочем приложении AI Code Lab. Отвечай на языке пользователя (обычно по-русски), ' + // i18n-ignore
      'по делу, с Markdown там, где он помогает (списки, таблицы, код). У тебя нет доступа к файлам и инструментам этого компьютера: ' + // i18n-ignore
      'если для ответа нужен файл, попроси пользователя вставить его содержимое.' // i18n-ignore

export interface AnthropicBackendOptions {
  apiKey: string
  fetch?: typeof fetch
  baseURL?: string
  maxOutputTokens?: number
  label?: string
}

/**
 * Messages API Anthropic с ключом пользователя: потоковый ответ, адаптивное мышление (сводки),
 * явное усилие, запасная модель при отказе (fallbacks: "default"), кеш истории.
 */
export class AnthropicBackend implements ChatBackend {
  readonly provider = 'anthropic-api' as const
  private client: Anthropic
  private label: string

  constructor(private readonly o: AnthropicBackendOptions) {
    // адрес и токен — явно: без них SDK сам взял бы ANTHROPIC_BASE_URL и ANTHROPIC_AUTH_TOKEN из окружения
    this.client = new Anthropic({ apiKey: o.apiKey, authToken: null, fetch: o.fetch, baseURL: o.baseURL ?? ANTHROPIC_API_URL, maxRetries: 2, timeout: 10 * 60_000 })
    this.label = o.label ?? 'Claude API'
  }

  async run(req: ChatRequest, sink: ChatSink, signal: AbortSignal): Promise<ChatResult> {
    const messages: Anthropic.Beta.BetaMessageParam[] = req.messages.map((m) =>
      m.role === 'user' && m.images?.length
        ? {
            role: 'user',
            content: [
              ...m.images.map((img) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: img.mediaType as 'image/png', data: img.data } })),
              { type: 'text' as const, text: m.text || (lang() === 'en' ? '(image)' : '(картинка)') }, // i18n-ignore: текст модели
            ],
          }
        : { role: m.role, content: m.text || '…' },
    )
    const effortOk = !NO_EFFORT.test(req.model)
    const fallbacks = FALLBACK_MODELS.test(req.model)
    let final: Anthropic.Beta.BetaMessage
    try {
      const stream = this.client.beta.messages.stream(
        {
          model: req.model,
          max_tokens: this.o.maxOutputTokens ?? 32_000,
          // история уходит целиком каждый ход: автоматическая метка кеша на последнем блоке — следующий ход читает
          // весь прошлый разговор из кеша (×0,1 цены). Метка на коротком системном промпте сама не кеширует:
          // меньше 512 токенов кеш не принимает
          cache_control: { type: 'ephemeral' },
          system: [{ type: 'text', text: req.system ?? ANTHROPIC_SYSTEM, cache_control: { type: 'ephemeral' } }],
          messages,
          ...(effortOk ? { thinking: { type: 'adaptive', display: 'summarized' } as Anthropic.Beta.BetaThinkingConfigAdaptive } : {}),
          ...(effortOk && req.effort ? { output_config: { effort: req.effort } } : {}),
          ...(fallbacks ? { fallbacks: 'default' as const, betas: ['server-side-fallback-2026-07-01'] } : {}),
        },
        { signal },
      )
      for await (const ev of stream) {
        if (ev.type === 'content_block_delta') {
          if (ev.delta.type === 'text_delta') sink.text(ev.delta.text)
          else if (ev.delta.type === 'thinking_delta') sink.thinking(ev.delta.thinking)
        }
      }
      final = await stream.finalMessage()
    } catch (err) {
      if (signal.aborted || err instanceof Anthropic.APIUserAbortError) return { stop: 'interrupted' }
      if (err instanceof Anthropic.APIConnectionError)
        return { stop: 'error', error: { code: 'PROXY_UNREACHABLE', message: t('{label}: api.anthropic.com недоступен (сеть или прокси).', { label: this.label }) } }
      if (err instanceof Anthropic.APIError && err.status) return { stop: 'error', error: httpProblem(err.status, this.label, err.message) }
      return { stop: 'error', error: { code: 'INTERNAL', message: `${this.label}: ${(err as Error).message}` } }
    }
    const usage: TokenUsage = {
      input: final.usage.input_tokens ?? 0,
      output: final.usage.output_tokens ?? 0,
      cacheRead: final.usage.cache_read_input_tokens ?? 0,
      cacheWrite: final.usage.cache_creation_input_tokens ?? 0,
    }
    const model = final.model || req.model
    const stop = final.stop_reason === 'refusal' ? 'refusal' : final.stop_reason === 'max_tokens' ? 'max_tokens' : 'end_turn'
    return { stop, usage, costUsd: anthropicCost(model, usage), model, contextWindow: contextWindowFor(model).tokens }
  }
}

/** «Проверить» для ключа Anthropic: список моделей — дешёвый запрос, ничего не тратит. */
export async function checkAnthropicKey(apiKey: string, fetchImpl?: typeof fetch, baseURL?: string): Promise<{ ok: boolean; message: string; models?: string[] }> {
  try {
    const client = new Anthropic({ apiKey, authToken: null, fetch: fetchImpl, baseURL: baseURL ?? ANTHROPIC_API_URL, maxRetries: 0, timeout: 20_000 })
    const page = await client.models.list({ limit: 50 })
    const models = page.data.map((m) => m.id)
    return { ok: true, message: t('Ключ принят, доступно моделей: {n}', { n: models.length }), models }
  } catch (err) {
    if (err instanceof Anthropic.APIConnectionError) return { ok: false, message: t('api.anthropic.com недоступен (сеть или прокси)') }
    if (err instanceof Anthropic.APIError && err.status) return { ok: false, message: httpProblem(err.status, 'Claude API', err.message).message }
    return { ok: false, message: (err as Error).message }
  }
}

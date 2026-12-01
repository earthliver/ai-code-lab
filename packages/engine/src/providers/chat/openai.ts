import type { ProviderKind, TokenUsage } from '@efpat/shared/agent'
import { lang, t } from '@efpat/shared/i18n'
import { costOf } from '@efpat/shared/prices'
import type { ChatBackend, ChatRequest, ChatResult, ChatSink } from './types'
import { httpProblem } from './types'

export const OPENAI_BASE_URL = 'https://api.openai.com/v1'

// подсказка «обычно по-русски» — только для русского интерфейса
export const OPENAI_SYSTEM =
  `You are an assistant in the workspace app AI Code Lab. Answer in the user’s language${lang() === 'en' ? '' : ' (usually Russian)'}, ` +
  'concisely, using Markdown where it helps. You have no access to files or tools on this computer.'

interface StreamOutcome {
  text: string
  finishReason: string
  refusal: boolean
  usage: { input: number; output: number; cached: number } | null
  model?: string
}

/**
 * Поток Chat Completions (SSE). Мышление локальных моделей приходит по-разному: полем
 * reasoning_content / reasoning (DeepSeek-подобные сборки, vLLM) или тегами <think>…</think> в тексте.
 */
export async function readChatStream(body: ReadableStream<Uint8Array>, sink: ChatSink): Promise<StreamOutcome> {
  const decoder = new TextDecoder()
  const reader = body.getReader()
  const out: StreamOutcome = { text: '', finishReason: '', refusal: false, usage: null }
  let buf = ''
  let inThink = false
  // хвост, который может оказаться началом тега (<thi… приходит одним куском, nk> — следующим)
  let held = ''
  const partialTag = (s: string): number => {
    for (let n = Math.min(s.length, 8); n > 0; n--) {
      const tail = s.slice(-n)
      if ('<think>'.startsWith(tail) || '</think>'.startsWith(tail)) return n
    }
    return 0
  }
  const emitText = (t: string, final = false) => {
    // <think> … </think> внутри текста — это мышление
    let rest = held + t
    held = ''
    if (!final) {
      const n = partialTag(rest)
      if (n) {
        held = rest.slice(-n)
        rest = rest.slice(0, -n)
      }
    }
    while (rest) {
      if (inThink) {
        const end = rest.indexOf('</think>')
        if (end < 0) {
          sink.thinking(rest)
          return
        }
        if (end) sink.thinking(rest.slice(0, end))
        rest = rest.slice(end + 8)
        inThink = false
      } else {
        const start = rest.indexOf('<think>')
        if (start < 0) {
          out.text += rest
          sink.text(rest)
          return
        }
        if (start) {
          out.text += rest.slice(0, start)
          sink.text(rest.slice(0, start))
        }
        rest = rest.slice(start + 7)
        inThink = true
      }
    }
  }
  const handle = (data: string) => {
    if (data === '[DONE]') return
    let j: {
      model?: string
      usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } }
      choices?: { delta?: { content?: string; reasoning_content?: string; reasoning?: string; refusal?: string }; finish_reason?: string }[]
    }
    try {
      j = JSON.parse(data)
    } catch {
      return
    }
    if (j.model) out.model = j.model
    if (j.usage)
      out.usage = {
        input: Number(j.usage.prompt_tokens ?? 0),
        output: Number(j.usage.completion_tokens ?? 0),
        cached: Number(j.usage.prompt_tokens_details?.cached_tokens ?? 0),
      }
    const choice = j.choices?.[0]
    if (!choice) return
    const d = choice.delta ?? {}
    const reasoning = d.reasoning_content ?? d.reasoning
    if (typeof reasoning === 'string' && reasoning) sink.thinking(reasoning)
    if (typeof d.content === 'string' && d.content) emitText(d.content)
    if (d.refusal) out.refusal = true
    if (choice.finish_reason) out.finishReason = String(choice.finish_reason)
  }
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buf += decoder.decode(value, { stream: true })
    let nl: number
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).replace(/\r$/, '')
      buf = buf.slice(nl + 1)
      if (line.startsWith('data:')) handle(line.slice(5).trim())
    }
  }
  if (buf.startsWith('data:')) handle(buf.slice(5).trim())
  if (held) emitText('', true)
  return out
}

export interface OpenAiBackendOptions {
  provider: Extract<ProviderKind, 'openai-api' | 'local-openai'>
  baseUrl: string
  apiKey?: string
  label: string
  fetch: typeof fetch
  maxOutputTokens?: number
  contextWindow?: number
}

/** Модели рассуждений OpenAI принимают reasoning_effort (low / medium / high). */
const REASONING = /^(gpt-5|o\d)/

/** OpenAI API и OpenAI-совместимые локальные серверы (Ollama, vLLM, LM Studio): потоковый Chat Completions. */
export class OpenAiBackend implements ChatBackend {
  readonly provider: Extract<ProviderKind, 'openai-api' | 'local-openai'>

  constructor(private readonly o: OpenAiBackendOptions) {
    this.provider = o.provider
  }

  async run(req: ChatRequest, sink: ChatSink, signal: AbortSignal): Promise<ChatResult> {
    const openai = this.provider === 'openai-api'
    const messages = [
      { role: 'system', content: req.system ?? OPENAI_SYSTEM },
      ...req.messages.map((m) =>
        m.role === 'user' && m.images?.length
          ? {
              role: 'user',
              content: [{ type: 'text', text: m.text }, ...m.images.map((img) => ({ type: 'image_url', image_url: { url: `data:${img.mediaType};base64,${img.data}` } }))],
            }
          : { role: m.role, content: m.text },
      ),
    ]
    const body: Record<string, unknown> = {
      model: req.model,
      messages,
      stream: true,
      stream_options: { include_usage: true },
      [openai ? 'max_completion_tokens' : 'max_tokens']: this.o.maxOutputTokens ?? 16_000,
    }
    if (openai && req.effort && REASONING.test(req.model)) body.reasoning_effort = req.effort === 'low' ? 'low' : req.effort === 'medium' ? 'medium' : 'high'
    let res: Response
    try {
      res = await this.o.fetch(`${this.o.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'text/event-stream',
          ...(this.o.apiKey ? { authorization: `Bearer ${this.o.apiKey}` } : {}),
        },
        body: JSON.stringify(body),
        signal,
        redirect: 'error',
      })
    } catch (e) {
      if (signal.aborted) return { stop: 'interrupted' }
      return {
        stop: 'error',
        error: { code: openai ? 'PROXY_UNREACHABLE' : 'INTERNAL', message: t('{label}: сервер недоступен ({error}).', { label: this.o.label, error: (e as Error).message }) },
      }
    }
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => '')
      return { stop: 'error', error: httpProblem(res.status, this.o.label, text) }
    }
    let out: StreamOutcome
    try {
      out = await readChatStream(res.body, sink)
    } catch (e) {
      if (signal.aborted) return { stop: 'interrupted' }
      return { stop: 'error', error: { code: 'INTERNAL', message: t('{label}: поток оборвался ({error}).', { label: this.o.label, error: (e as Error).message }) } }
    }
    const usage: TokenUsage | undefined = out.usage
      ? { input: out.usage.input - out.usage.cached, output: out.usage.output, cacheRead: out.usage.cached, cacheWrite: 0 }
      : undefined
    const stop = out.refusal || out.finishReason === 'content_filter' ? 'refusal' : out.finishReason === 'length' ? 'max_tokens' : 'end_turn'
    // стоимость хода — у OpenAI по прейскуранту (у локальных моделей её нет)
    const costUsd = openai && usage ? (costOf(out.model ?? req.model, usage) ?? undefined) : undefined
    return { stop, usage, model: out.model, contextWindow: this.o.contextWindow ?? (openai ? 400_000 : undefined), ...(costUsd !== undefined ? { costUsd } : {}) }
  }
}

/** «Проверить»: список моделей сервера (GET /models). */
export async function checkOpenAiCompatible(
  baseUrl: string,
  apiKey: string | undefined,
  label: string,
  fetchImpl: typeof fetch,
): Promise<{ ok: boolean; message: string; models?: string[] }> {
  let res: Response
  try {
    res = await fetchImpl(`${baseUrl}/models`, {
      headers: { accept: 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
      signal: AbortSignal.timeout(20_000),
      redirect: 'error',
    })
  } catch (e) {
    return { ok: false, message: t('{label}: сервер недоступен ({error})', { label, error: (e as Error).message }) }
  }
  if (!res.ok) return { ok: false, message: httpProblem(res.status, label, await res.text().catch(() => '')).message }
  const j = (await res.json().catch(() => ({}))) as { data?: { id?: string }[]; models?: { name?: string; model?: string }[] }
  const models = [...(j.data ?? []).map((m) => String(m.id ?? '')), ...(j.models ?? []).map((m) => String(m.model ?? m.name ?? ''))].filter(Boolean)
  const uniq = [...new Set(models)].sort()
  return { ok: true, message: uniq.length ? t('Сервер ответил, моделей: {n}', { n: uniq.length }) : t('Сервер ответил, но не назвал ни одной модели'), models: uniq }
}

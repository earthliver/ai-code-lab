/**
 * Тестовый сервер моделей на 127.0.0.1: потоковые ответы в форматах Anthropic Messages API и
 * OpenAI Chat Completions, плюс списки моделей. Сеть и ключи не нужны — для тестов и ручной
 * проверки окна (`node --import tsx tools/fake-llm.ts`).
 */
import http from 'node:http'
import type { AddressInfo } from 'node:net'

export interface FakeReply {
  text?: string
  thinking?: string
  status?: number
  errorBody?: string
  delayMs?: number
  /** задержка между кусками ответа (проверка «Остановить») */
  chunkDelayMs?: number
  stop?: string
}

export interface FakeLlm {
  url: string
  /** тела запросов к /v1/messages и /v1/chat/completions */
  bodies: Record<string, unknown>[]
  headers: Record<string, string | string[] | undefined>[]
  /** следующие ответы; если кончились — эхо последнего сообщения */
  replies: FakeReply[]
  models: string[]
  close(): Promise<void>
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function lastUserText(body: Record<string, unknown>): string {
  const msgs = (body.messages as { role: string; content: unknown }[]) ?? []
  const last = [...msgs].reverse().find((m) => m.role === 'user')
  if (!last) return ''
  if (typeof last.content === 'string') return last.content
  return ((last.content as { type: string; text?: string }[]) ?? []).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('')
}

export async function startFakeLlm(): Promise<FakeLlm> {
  const api: FakeLlm = { url: '', bodies: [], headers: [], replies: [], models: ['fake-small', 'fake-large'], close: async () => undefined }
  const server = http.createServer((req, res) => {
    let raw = ''
    // кириллица на границе кусков: без декодера потока буква бьётся надвое (тест «окно истории» падал через раз)
    req.setEncoding('utf8')
    req.on('data', (c) => (raw += c))
    req.on('end', async () => {
      const path = (req.url ?? '').replace(/\?.*$/, '')
      if (req.method === 'GET' && /\/models$/.test(path)) {
        const auth = req.headers.authorization ?? req.headers['x-api-key']
        if (String(auth ?? '').includes('bad')) {
          res.writeHead(401, { 'content-type': 'application/json' })
          return res.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }))
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ data: api.models.map((id) => ({ id, type: 'model', display_name: id, created_at: '2026-01-01T00:00:00Z' })), has_more: false, first_id: null, last_id: null }))
      }
      let body: Record<string, unknown> = {}
      try {
        body = JSON.parse(raw || '{}')
      } catch {
        // пустое тело
      }
      api.bodies.push(body)
      api.headers.push(req.headers)
      const r: FakeReply = api.replies.shift() ?? { text: `Эхо: ${lastUserText(body)}` }
      if (r.delayMs) await sleep(r.delayMs)
      if (r.status) {
        res.writeHead(r.status, { 'content-type': 'application/json' })
        return res.end(r.errorBody ?? JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'fake error' } }))
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
      const text = r.text ?? ''
      const chunks = text.match(/[\s\S]{1,6}/g) ?? []
      const write = async (s: string) => {
        if (res.destroyed) return
        res.write(s)
        if (r.chunkDelayMs) await sleep(r.chunkDelayMs)
      }
      if (/\/v1\/messages$/.test(path)) {
        const ev = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`
        const model = String(body.model ?? 'claude-fake')
        await write(ev('message_start', { message: { id: 'msg_fake', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 120, output_tokens: 1, cache_read_input_tokens: 30, cache_creation_input_tokens: 0 } } }))
        let index = 0
        if (r.thinking) {
          await write(ev('content_block_start', { index, content_block: { type: 'thinking', thinking: '', signature: '' } }))
          await write(ev('content_block_delta', { index, delta: { type: 'thinking_delta', thinking: r.thinking } }))
          await write(ev('content_block_delta', { index, delta: { type: 'signature_delta', signature: 'sig' } }))
          await write(ev('content_block_stop', { index }))
          index++
        }
        await write(ev('content_block_start', { index, content_block: { type: 'text', text: '' } }))
        for (const c of chunks) await write(ev('content_block_delta', { index, delta: { type: 'text_delta', text: c } }))
        await write(ev('content_block_stop', { index }))
        await write(ev('message_delta', { delta: { stop_reason: r.stop ?? 'end_turn', stop_sequence: null }, usage: { output_tokens: 42 } }))
        await write(ev('message_stop', {}))
      } else {
        const model = String(body.model ?? 'fake')
        const chunk = (delta: object, finish: string | null = null) => `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
        if (r.thinking) await write(chunk({ reasoning_content: r.thinking }))
        for (const c of chunks) await write(chunk({ content: c }))
        await write(chunk({}, r.stop ?? 'stop'))
        await write(`data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', model, choices: [], usage: { prompt_tokens: 50, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 10 } } })}\n\n`)
        await write('data: [DONE]\n\n')
      }
      res.end()
    })
  })
  await new Promise<void>((ok) => server.listen(Number(process.env.FAKE_LLM_PORT ?? 0), '127.0.0.1', ok))
  api.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  api.close = () =>
    new Promise((ok) => {
      server.closeAllConnections()
      server.close(() => ok())
    })
  return api
}

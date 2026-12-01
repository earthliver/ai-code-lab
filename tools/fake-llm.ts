// Тестовый OpenAI-совместимый сервер для ручной проверки окна (аккаунт «Локальная модель»).
//   node --import tsx tools/fake-llm.ts [порт]      → http://127.0.0.1:<порт>/v1
// Отвечает эхом с разметкой Markdown и мышлением в <think>; сеть и ключи не нужны.
import { startFakeLlm } from '../packages/engine/src/testing/fakeLlm'

process.env.FAKE_LLM_PORT = process.argv[2] ?? '11999'
const llm = await startFakeLlm()
llm.models = ['fake-qwen-coder', 'fake-llama']
const orig = llm.replies
// бесконечный запас ответов: каждый — по последнему запросу
Object.defineProperty(llm, 'replies', {
  get() {
    const last = llm.bodies.at(-1) as { messages?: { role: string; content: unknown }[] } | undefined
    const q = [...(last?.messages ?? [])].reverse().find((m) => m.role === 'user')
    const text = typeof q?.content === 'string' ? q.content : '…'
    orig.length = 0
    orig.push({
      text: `<think>Пользователь спросил: ${text.slice(0, 60)}</think>**Тестовый ответ** на «${text.slice(0, 200)}».\n\n- пункт один\n- пункт два\n\n\`\`\`ts\nconst ok = true\n\`\`\``,
      chunkDelayMs: 30,
    })
    return orig
  },
})
console.log(`тестовая модель: ${llm.url}/v1`)

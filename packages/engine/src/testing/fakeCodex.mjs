// Подделка `codex app-server` для тестов (протокол — как у Codex CLI 0.167, спайк S7): JSON-RPC построчно по stdio.
// Запуск: node fakeCodex.mjs app-server. Поведение задаёт FAKE_CODEX (JSON):
//   account   — ответ account/read (по умолчанию ChatGPT, x@example.com, план team);
//   log       — путь: сюда пишутся все входящие сообщения (по строке JSON), чтобы тест видел, что прислал клиент.
// Ход по тексту запроса: «approve» — команда с подтверждением (принято → вывод, отклонено → отказ); «slow» — ответ
// идёт, пока не прервут (turn/interrupt); «fail» — ход с ошибкой; иначе — ответ «echo: <текст>».
import { appendFileSync } from 'node:fs'
import { createInterface } from 'node:readline'

const cfg = JSON.parse(process.env.FAKE_CODEX || '{}')
const account = cfg.account !== undefined ? cfg.account : { account: { type: 'chatgpt', email: 'x@example.com', planType: 'team', workspaceName: 'Example' }, requiresOpenaiAuth: true }
const send = (m) => process.stdout.write(JSON.stringify(m) + '\n')
const note = (m) => cfg.log && appendFileSync(cfg.log, JSON.stringify(m) + '\n')
let seq = 0
const uid = (p) => `${p}-${++seq}`
const threads = new Map()
const waiting = new Map()
let serverReq = 1000
let active = null

function ask(method, params) {
  const id = ++serverReq
  send({ id, method, params })
  return new Promise((ok) => waiting.set(id, ok))
}

async function runTurn(threadId, turnId, text) {
  const n = (method, params) => send({ method, params: { threadId, turnId, ...params } })
  const st = active
  send({ method: 'turn/started', params: { threadId, turn: { id: turnId, status: 'inProgress', items: [] } } })
  const user = uid('u')
  n('item/started', { item: { type: 'userMessage', id: user, content: [{ type: 'text', text, text_elements: [] }] } })
  n('item/completed', { item: { type: 'userMessage', id: user, content: [{ type: 'text', text, text_elements: [] }] } })
  let status = 'completed'
  let error = null
  if (/approve/i.test(text)) {
    const cmd = uid('exec')
    const command = 'powershell -NoProfile -Command "Set-Content hello.txt hi"'
    n('item/started', { item: { type: 'commandExecution', id: cmd, command, cwd: threads.get(threadId).cwd, status: 'inProgress', commandActions: [] } })
    const r = await ask('item/commandExecution/requestApproval', { kind: 'command', threadId, turnId, itemId: cmd, command, cwd: threads.get(threadId).cwd, reason: 'Allow writing hello.txt?' })
    const accepted = r.decision === 'accept' || r.decision === 'acceptForSession'
    if (accepted) n('item/commandExecution/outputDelta', { itemId: cmd, delta: 'done\r\n' })
    n('item/completed', { item: { type: 'commandExecution', id: cmd, command, cwd: threads.get(threadId).cwd, status: accepted ? 'completed' : 'declined', exitCode: accepted ? 0 : null, aggregatedOutput: accepted ? 'done\r\n' : null, commandActions: [] } })
    text = accepted ? 'file created' : 'file not created'
  }
  if (/slow/i.test(text)) {
    const msg = uid('msg')
    n('item/started', { item: { type: 'agentMessage', id: msg, text: '', phase: 'final_answer' } })
    for (let i = 0; i < 400 && !st.interrupted; i++) {
      n('item/agentMessage/delta', { itemId: msg, delta: 'word ' })
      await new Promise((r) => setTimeout(r, 25))
    }
    status = st.interrupted ? 'interrupted' : 'completed'
    n('item/completed', { item: { type: 'agentMessage', id: msg, text: 'word …', phase: 'final_answer' } })
  } else if (/fail/i.test(text)) {
    status = 'failed'
    error = { message: 'model overloaded', codexErrorInfo: null }
    send({ method: 'error', params: { threadId, turnId, error, willRetry: false } })
  } else {
    const think = uid('rs')
    n('item/started', { item: { type: 'reasoning', id: think, summary: [], content: [] } })
    n('item/reasoning/summaryTextDelta', { itemId: think, delta: 'thinking about it', summaryIndex: 0 })
    n('item/completed', { item: { type: 'reasoning', id: think, summary: ['thinking about it'], content: [] } })
    const msg = uid('msg')
    const answer = `echo: ${text}`
    n('item/started', { item: { type: 'agentMessage', id: msg, text: '', phase: 'final_answer' } })
    for (const part of answer.match(/.{1,6}/gs)) n('item/agentMessage/delta', { itemId: msg, delta: part })
    n('item/completed', { item: { type: 'agentMessage', id: msg, text: answer, phase: 'final_answer' } })
  }
  send({ method: 'thread/tokenUsage/updated', params: { threadId, turnId, tokenUsage: { total: { totalTokens: 1200, inputTokens: 1000, cachedInputTokens: 800, outputTokens: 200, reasoningOutputTokens: 20 }, last: { totalTokens: 1200, inputTokens: 1000, cachedInputTokens: 800, outputTokens: 200, reasoningOutputTokens: 20 }, modelContextWindow: 272000 } } })
  send({ method: 'account/rateLimits/updated', params: { rateLimits: { limitId: 'codex', primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1795182954 }, secondary: { usedPercent: 3, windowDurationMins: 10080, resetsAt: 1795769754 }, planType: 'team' } } })
  if (active?.turnId === turnId) active = null
  send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status, error, items: [] } } })
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line)
  note(m)
  if (m.method === undefined) {
    waiting.get(m.id)?.(m.result ?? {})
    waiting.delete(m.id)
    return
  }
  const reply = (result) => send({ id: m.id, result })
  const p = m.params ?? {}
  switch (m.method) {
    case 'initialize':
      return reply({ userAgent: 'fake-codex/0.0.0', codexHome: 'C:\\fake\\.codex', platformFamily: 'windows', platformOs: 'windows' })
    case 'initialized':
      return
    case 'account/read':
      return reply(account)
    case 'account/rateLimits/read':
      return reply({ rateLimits: { limitId: 'codex', primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: 1795182954 }, secondary: { usedPercent: 2, windowDurationMins: 10080, resetsAt: 1795769754 }, planType: 'team' } })
    case 'model/list':
      return reply({ data: [{ id: 'gpt-6.2-astra', displayName: 'GPT-6.2-Astra', hidden: false, isDefault: false }, { id: 'gpt-6.2-sol', displayName: 'GPT-6.2-Sol', hidden: false, isDefault: true }, { id: 'secret', hidden: true }] })
    case 'thread/start':
    case 'thread/resume': {
      const id = m.method === 'thread/resume' ? p.threadId : uid('thread')
      threads.set(id, { cwd: p.cwd ?? process.cwd(), model: p.model ?? 'gpt-6.2-sol' })
      return reply({ thread: { id }, model: p.model ?? 'gpt-6.2-sol', modelProvider: 'openai', cwd: p.cwd, approvalPolicy: p.approvalPolicy ?? 'on-request', sandbox: { type: 'readOnly', networkAccess: false }, reasoningEffort: null })
    }
    case 'turn/start': {
      const turnId = uid('turn')
      active = { turnId, interrupted: false }
      reply({ turn: { id: turnId, status: 'inProgress', items: [] } })
      const text = (p.input ?? []).map((i) => i.text ?? '').join('\n')
      void runTurn(p.threadId, turnId, text)
      return
    }
    case 'turn/interrupt':
      if (active) active.interrupted = true
      active = null
      return reply({})
    default:
      return send({ id: m.id, error: { code: -32601, message: `fake: ${m.method} not supported` } })
  }
})

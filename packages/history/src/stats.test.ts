import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { costOf } from '@efpat/shared/prices'
import { bucketsBetween } from '@efpat/shared/stats'
import { Indexer, IndexStore, registerStatsFunctions, runStats, usageDelta } from './index'

// Синтетическая история: сессия основного входа (VS Code), сессия доп. аккаунта Claude (CLI) и чат Codex
// с токенами нарастающим итогом. Время — UTC, часовой пояс запроса — +3 ч.
const T = Date.parse('2026-11-16T09:00:00Z') // понедельник, 12:00 по +3
const MAIN = '11111111-2222-4333-8444-555555555555'
const EXTRA = '66666666-7777-4888-8999-aaaaaaaaaaaa'
const CODEX = 'thread-1'
const iso = (dt: number) => new Date(T + dt * 1000).toISOString()

let n = 0
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`

function journal(sid: string, entrypoint: string, cwd: string, dayShift: number): string {
  const b = (dt: number) => ({ sessionId: sid, cwd, version: '2.1.290', entrypoint, timestamp: iso(dayShift * 86400 + dt) })
  const recs = [
    { type: 'user', uuid: uuid(), message: { role: 'user', content: 'Собери отчёт' }, ...b(1) },
    { type: 'assistant', uuid: uuid(), message: { id: `m1-${sid}`, model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: `tu-${sid}`, name: 'Bash', input: { command: 'ls' } }], usage: { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 10_000, cache_creation_input_tokens: 0 } }, ...b(2) },
    { type: 'user', uuid: uuid(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `tu-${sid}`, content: 'нет доступа', is_error: true }] }, ...b(3) },
    { type: 'assistant', uuid: uuid(), message: { id: `m2-${sid}`, model: 'claude-sonnet-5-5', content: [{ type: 'text', text: 'Готово' }], usage: { input_tokens: 500, output_tokens: 50, cache_read_input_tokens: 0, cache_creation_input_tokens: 2000 } }, ...b(4) },
  ]
  return recs.map((r) => JSON.stringify(r)).join('\n') + '\n'
}

test('статистика: стоимость по тарифам, корзины по местному времени, источники, аккаунты, Codex разностями', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'efpat-history-stats-'))
  const claude = join(dir, '.claude')
  const homes = join(dir, 'homes')
  const app = join(dir, 'transcripts')
  mkdirSync(join(claude, 'projects', 'C--work-demo'), { recursive: true })
  mkdirSync(join(homes, 'acc-2', 'projects', 'C--work-other'), { recursive: true })
  mkdirSync(join(homes, 'grok-1'), { recursive: true }) // у Grok журналов Claude нет — не корень
  mkdirSync(join(app, 'codex-chatgpt', '2026-11'), { recursive: true })
  writeFileSync(join(claude, 'projects', 'C--work-demo', `${MAIN}.jsonl`), journal(MAIN, 'claude-vscode', 'C:\\work\\demo', 0))
  writeFileSync(join(homes, 'acc-2', 'projects', 'C--work-other', `${EXTRA}.jsonl`), journal(EXTRA, 'cli', 'C:\\work\\other', 1))
  const codex = [
    { t: 'meta', v: 1, id: CODEX, provider: 'codex-chatgpt', accountId: 'codex-1', accountLabel: 'Codex', cwd: 'C:\\work\\demo', createdAt: T },
    { t: 'user', id: 'u1', ts: T + 1000, text: 'Привет' },
    { t: 'assistant', id: 'a1', ts: T + 2000, model: 'gpt-6.2-sol', text: 'Привет', usage: { input: 100, output: 10, cacheRead: 0, cacheWrite: 0 } },
    { t: 'user', id: 'u2', ts: T + 3000, text: 'Ещё' },
    // нарастающий итог: ход — 50 входа и 5 выхода
    { t: 'assistant', id: 'a2', ts: T + 4000, model: 'gpt-6.2-sol', text: 'Ещё', usage: { input: 150, output: 15, cacheRead: 0, cacheWrite: 0 } },
  ]
  writeFileSync(join(app, 'codex-chatgpt', '2026-11', `${CODEX}.jsonl`), codex.map((l) => JSON.stringify(l)).join('\n') + '\n')

  const store = new IndexStore(join(dir, 'index', 'index.db'))
  const indexer = new Indexer(store, { claudeDir: claude, appTranscriptsDir: app, accountHomes: homes })
  try {
    await indexer.runFull()
    registerStatsFunctions(store.db)
    const tz = 180
    const req = { from: T - 86400_000, to: T + 3 * 86400_000, bucket: 'day' as const, tzOffsetMin: tz }
    const r = runStats(store.db, req)

    // стоимость = сумма по ответам (Opus и Sonnet), Codex — без оценки
    const opus = costOf('claude-opus-5-5', { input: 1000, output: 100, cacheRead: 10_000, cacheWrite: 0 })!
    const sonnet = costOf('claude-sonnet-5-5', { input: 500, output: 50, cacheRead: 0, cacheWrite: 2000 })!
    assert.ok(Math.abs(r.totals.costUsd - 2 * (opus + sonnet)) < 1e-6, String(r.totals.costUsd))
    assert.equal(r.totals.unpricedTokens, 165, 'Codex: 110 + 55 токенов разностями, а не 110 + 165')
    assert.equal(r.totals.sessions, 3)
    assert.equal(r.totals.prompts, 4)
    assert.equal(r.totals.toolCalls, 2)
    assert.equal(r.totals.toolErrors, 2)
    assert.equal(r.totals.activeDays, 2)
    assert.deepEqual(r.buckets, bucketsBetween(req.from, req.to, 'day', tz))
    assert.deepEqual(r.buckets.slice(0, 2), ['2026-11-15', '2026-11-16'])

    // источники и аккаунты
    const src = Object.fromEntries(r.bySource.map((x) => [x.key, x.sessions]))
    assert.deepEqual(src, { vscode: 1, cli: 1, 'codex-chatgpt': 1 })
    const acc = Object.fromEntries(r.byAccount.map((x) => [x.key, x.sessions]))
    assert.deepEqual(acc, { 'claude-main': 1, 'acc-2': 1, 'codex-1': 1 })
    const s2 = store.db.prepare('SELECT account FROM session WHERE key = ?').get(`claude:${EXTRA}`) as { account: string }
    assert.equal(s2.account, 'acc-2', 'сессия доп. аккаунта помечена его id')

    // день по местному времени: сессия доп. аккаунта — 17.11
    const day17 = r.byTimeModel.filter((p) => p.bucket === '2026-11-17')
    assert.equal(day17.reduce((n, p) => n + p.tokens.input, 0), 1500)
    // карта активности: понедельник 12:00 по +3
    assert.equal(r.heat[0]![12], 3, 'запрос сессии основного входа и два запроса Codex')

    // отборы: только Claude Code из VS Code
    const only = runStats(store.db, { ...req, filters: { sources: ['vscode'] } })
    assert.equal(only.totals.sessions, 1)
    assert.ok(Math.abs(only.totals.costUsd - (opus + sonnet)) < 1e-6)
    // отбор по модели касается токенов
    const sonnetOnly = runStats(store.db, { ...req, filters: { models: ['claude-sonnet-5-5'] } })
    assert.equal(sonnetOnly.totals.tokens.output, 100)
    // топ: сессии по стоимости, Codex без оценки — в конце
    assert.equal(r.top.at(-1)!.key, `app:${CODEX}`)
    assert.equal(r.top[0]!.prompts, 1)
    assert.ok(r.facets.models.includes('gpt-6.2-sol'))
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('разности токенов Codex: итог уменьшился — ход равен итогу', () => {
  assert.deepEqual(usageDelta(null, { input: 5, output: 1, cacheRead: 0, cacheWrite: 0 }), { input: 5, output: 1, cacheRead: 0, cacheWrite: 0 })
  assert.deepEqual(usageDelta({ input: 5, output: 1, cacheRead: 0, cacheWrite: 0 }, { input: 9, output: 3, cacheRead: 2, cacheWrite: 0 }), { input: 4, output: 2, cacheRead: 2, cacheWrite: 0 })
  assert.deepEqual(usageDelta({ input: 50, output: 1, cacheRead: 0, cacheWrite: 0 }, { input: 9, output: 3, cacheRead: 0, cacheWrite: 0 }), { input: 9, output: 3, cacheRead: 0, cacheWrite: 0 })
})

test('корзины периода: недели с понедельника, месяцы', () => {
  const from = Date.parse('2026-11-04T00:00:00Z')
  const to = Date.parse('2026-12-02T00:00:00Z')
  assert.deepEqual(bucketsBetween(from, to, 'week', 0), ['2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30'])
  assert.deepEqual(bucketsBetween(from, to, 'month', 0), ['2026-11', '2026-12'])
})

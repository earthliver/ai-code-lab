import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Indexer, IndexStore, loadTranscript, makeSnippet, parseDateRange, parseQuery, positiveLeaves, search, UserStore, listSessions, promptFeed, normalize, stems, sessionsForFile } from './index'

/**
 * Синтетический ~/.claude во временной папке: настоящие журналы в тестах не участвуют.
 * Записи повторяют формат Claude Code 2.1.x (по обследованию журналов).
 */
const SID = '11111111-2222-3333-4444-555555555555'
const HIST_SID = '99999999-8888-7777-6666-555555555555'
const PROJ = 'C--work-demo'
const T = Date.parse('2026-09-15T10:00:00Z')
const iso = (dt: number) => new Date(T + dt * 1000).toISOString()
const ESC = String.fromCharCode(27)
const NUL = String.fromCharCode(0)

let n = 0
const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`
const base = (dt: number) => ({ sessionId: SID, cwd: 'C:\\work\\demo', version: '2.1.290', entrypoint: 'claude-vscode', gitBranch: 'main', timestamp: iso(dt), userType: 'external' })

function mainRecords() {
  const u1 = uuid()
  const recs: Record<string, unknown>[] = [
    { type: 'attachment', uuid: uuid(), attachment: { type: 'skill_listing', names: ['vacations', 'trips'] }, ...base(0) },
    { type: 'user', uuid: u1, parentUuid: null, origin: { kind: 'human' }, message: { role: 'user', content: 'Сделай отчёт по запросам за сентябрь, почта ivan.petrov@example.com, ключ sk-ant-api03-ABCDEFGHIJKLMNOP' }, ...base(1) },
    // ответ ассистента разбит на записи по блокам; usage одинаковый — считаем один раз
    { type: 'assistant', uuid: uuid(), message: { id: 'msg_1', model: 'claude-opus-5-5', content: [{ type: 'thinking', thinking: 'Нужно посмотреть журналы' }], usage: { input_tokens: 10, output_tokens: 50, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0 } }, ...base(2) },
    { type: 'assistant', uuid: uuid(), message: { id: 'msg_1', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'npm run build -- --token sk-ant-api03-QRSTUVWXYZ123456', description: 'Сборка' } }], usage: { input_tokens: 10, output_tokens: 50, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0 } }, ...base(3) },
    { type: 'user', uuid: uuid(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: `${ESC}[32mok${ESC}[0m build passed${NUL}`, is_error: false }] }, ...base(4) },
    { type: 'assistant', uuid: uuid(), message: { id: 'msg_2', model: 'claude-opus-5-5', content: [{ type: 'tool_use', id: 'toolu_2', name: 'Edit', input: { file_path: 'C:\\work\\demo\\SalesBoard.tsx', old_string: 'a', new_string: 'b' } }], usage: { input_tokens: 5, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }, ...base(5) },
    { type: 'user', uuid: uuid(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_2', content: 'Ошибка: файл изменён', is_error: true }] }, ...base(6) },
    { type: 'assistant', uuid: uuid(), message: { id: 'msg_3', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Готово: отчёт собран, запросом проверил загрузку.' }], usage: { input_tokens: 5, output_tokens: 30, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } }, ...base(7) },
    // запрос, набранный пока агент работал: массив блоков
    { type: 'attachment', uuid: uuid(), attachment: { type: 'queued_command', commandMode: 'prompt', origin: { kind: 'human' }, prompt: [{ type: 'text', text: 'И ещё добавь график букингов' }] }, ...base(8) },
    { type: 'user', uuid: uuid(), message: { role: 'user', content: '<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>sonnet</command-args>' }, ...base(9) },
    { type: 'user', uuid: uuid(), origin: { kind: 'task-notification' }, message: { role: 'user', content: '<task-notification>\n<task-id>agentabc</task-id>\n<status>completed</status>\n<summary>Субагент нашёл три сессии</summary>\n<result>Список готов</result>\n</task-notification>' }, ...base(10) },
    { type: 'system', subtype: 'compact_boundary', uuid: uuid(), content: 'Conversation compacted', compactMetadata: { trigger: 'auto', preTokens: 150000 }, ...base(11) },
    { type: 'user', uuid: uuid(), isCompactSummary: true, message: { role: 'user', content: 'Сводка: обсуждали отчёт по загрузке' }, ...base(12) },
    { type: 'user', uuid: uuid(), message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] }, ...base(13) },
    // время идёт назад — порядок берётся из файла
    { type: 'user', uuid: uuid(), origin: { kind: 'human' }, message: { role: 'user', content: 'Последний вопрос про прокси' }, ...base(-100) },
    { type: 'ai-title', aiTitle: 'Отчёт по запросам', sessionId: SID },
    { type: 'custom-title', customTitle: 'Мой отчёт', sessionId: SID },
    { type: 'pr-link', prUrl: 'https://gitlab.example/mr/1', sessionId: SID },
  ]
  return { recs, u1 }
}

function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'efpat-history-'))
  const claude = join(dir, '.claude')
  const proj = join(claude, 'projects', PROJ)
  mkdirSync(join(proj, SID, 'subagents'), { recursive: true })
  mkdirSync(join(claude, 'plans'), { recursive: true })
  const { recs, u1 } = mainRecords()
  const lines = recs.map((r) => JSON.stringify(r))
  // переписанная копия первой записи с тем же uuid (так делает расширение VS Code)
  lines.splice(5, 0, lines[1]!)
  writeFileSync(join(proj, `${SID}.jsonl`), lines.join('\n') + '\n')
  writeFileSync(
    join(proj, SID, 'subagents', 'agent-agentabc.jsonl'),
    [
      { type: 'user', uuid: uuid(), isSidechain: true, message: { role: 'user', content: 'Найди сессии про отпуска' }, ...base(20) },
      { type: 'assistant', uuid: uuid(), isSidechain: true, message: { id: 'msg_s1', model: 'claude-sonnet-5', content: [{ type: 'text', text: 'Нашёл три сессии' }] }, ...base(21) },
    ]
      .map((r) => JSON.stringify(r))
      .join('\n') + '\n',
  )
  writeFileSync(join(proj, SID, 'subagents', 'agent-agentabc.meta.json'), JSON.stringify({ agentType: 'Explore', description: 'Поиск сессий', toolUseId: 'toolu_9' }))
  writeFileSync(
    join(claude, 'history.jsonl'),
    [
      { display: 'Старый запрос без журнала про отпуска', pastedContents: {}, timestamp: T - 86_400_000 * 40, project: 'C:\\old', sessionId: HIST_SID },
      { display: 'Сделай отчёт по запросам за сентябрь', pastedContents: {}, timestamp: T + 1000, project: 'C:\\work\\demo', sessionId: SID },
    ]
      .map((r) => JSON.stringify(r))
      .join('\n') + '\n',
  )
  writeFileSync(join(claude, 'plans', 'happy-blue-fox.md'), '# План внедрения поиска\n\n- [ ] индекс\n- [ ] язык запросов\n')
  const store = new IndexStore(join(dir, 'index', 'index.db'))
  const user = new UserStore(join(dir, 'user.db'))
  const indexer = new Indexer(store, { claudeDir: claude })
  return { dir, claude, proj, store, user, indexer, u1, cleanup: () => (store.close(), user.close(), rmSync(dir, { recursive: true, force: true })) }
}

test('нормализация и основы слов: ё→е, регистр, длина сохраняется', () => {
  assert.equal(normalize('ОТЧЁТ'), 'отчет')
  assert.equal(normalize('Ёлка').length, 4)
  assert.ok(stems('запросы запросом').split(' ').includes('запрос'))
})

test('индексатор: дубли, виды сообщений, заголовок, субагент, history.jsonl, план', async () => {
  const t = setup()
  try {
    await t.indexer.runFull()
    const st = t.indexer.status()
    assert.equal(st.dupSkipped, 1)
    const kinds = Object.fromEntries((t.store.db.prepare('SELECT kind, count(*) AS n FROM msg GROUP BY kind').all() as { kind: string; n: number }[]).map((r) => [r.kind, r.n]))
    assert.equal(kinds.prompt, 3) // два запроса сессии + один из history.jsonl без журнала
    assert.equal(kinds.queued_prompt, 1)
    assert.equal(kinds.command, 1)
    assert.equal(kinds.subagent_answer, 1)
    assert.equal(kinds.compact_summary, 1)
    assert.equal(kinds.interrupt, 1)
    assert.equal(kinds.subagent_prompt, 1)
    const s = t.store.db.prepare('SELECT * FROM session WHERE key = ?').get(`claude:${SID}`) as Record<string, unknown>
    assert.equal(s.title, 'Мой отчёт')
    assert.equal(s.branch, 'main')
    assert.equal(s.pr_url, 'https://gitlab.example/mr/1')
    assert.equal(s.n_errors, 1)
    assert.equal(s.n_compactions, 1)
    assert.equal(s.tokens_out, 50 + 20 + 30) // msg_1 учтён один раз
    assert.equal(s.n_subagents, 1)
    const sub = t.store.db.prepare('SELECT * FROM subagent WHERE session = ?').get(`claude:${SID}`) as Record<string, unknown>
    assert.equal(sub.agent_type, 'Explore')
    assert.equal(sub.status, 'completed')
    const hist = t.store.db.prepare('SELECT * FROM session WHERE key = ?').get(`claude:${HIST_SID}`) as Record<string, unknown>
    assert.equal(hist.history_only, 1)
    // запрос из history.jsonl для сессии с журналом не дублируется
    const dup = t.store.db.prepare("SELECT count(*) AS n FROM msg WHERE session = ? AND body LIKE 'Сделай отчёт%'").get(`claude:${SID}`) as { n: number }
    assert.equal(dup.n, 1)
    assert.ok(t.store.db.prepare("SELECT 1 FROM session WHERE key = 'plan:happy-blue-fox' AND title = 'План внедрения поиска'").get())
  } finally {
    t.cleanup()
  }
})

test('индекс: почта и ключи замаскированы, ANSI и NUL вычищены', async () => {
  const t = setup()
  try {
    await t.indexer.runFull()
    const all = (t.store.db.prepare('SELECT body FROM msg').all() as { body: string }[]).map((r) => r.body).join('\n')
    assert.ok(!all.includes('ivan.petrov@'))
    assert.ok(all.includes('i***@example.com'))
    assert.ok(!all.includes('ABCDEFGHIJKLMNOP'))
    assert.ok(!all.includes('QRSTUVWXYZ123456'), 'ключ во вводе инструмента (data) тоже замаскирован')
    assert.ok(!all.includes(ESC) && !all.includes(NUL))
  } finally {
    t.cleanup()
  }
})

test('дочитывание: новые строки добавляются, переписанный файл индексируется заново', async () => {
  const t = setup()
  try {
    await t.indexer.runFull()
    const before = (t.store.db.prepare('SELECT count(*) AS n FROM msg').get() as { n: number }).n
    const file = join(t.proj, `${SID}.jsonl`)
    appendFileSync(file, JSON.stringify({ type: 'user', uuid: uuid(), origin: { kind: 'human' }, message: { role: 'user', content: 'Новый запрос про индекс' }, ...base(30) }) + '\n')
    await t.indexer.indexPath(file)
    const after = (t.store.db.prepare('SELECT count(*) AS n FROM msg').get() as { n: number }).n
    assert.equal(after, before + 1)
    assert.equal(search(t.store, null, { query: 'индекс in:prompt' }).total, 1)
    // начало файла переписано — старые сообщения уходят
    writeFileSync(file, JSON.stringify({ type: 'user', uuid: uuid(), origin: { kind: 'human' }, message: { role: 'user', content: 'Совсем другой разговор' }, ...base(0) }) + '\n')
    await t.indexer.indexPath(file)
    const left = t.store.db.prepare('SELECT count(*) AS n FROM msg WHERE session = ? AND agent_id = ? AND kind = ?').get(`claude:${SID}`, '', 'prompt') as { n: number }
    assert.equal(left.n, 1)
    assert.equal(search(t.store, null, { query: 'загрузку' }).total, 0)
  } finally {
    t.cleanup()
  }
})

test('разбор запроса: поля, отрицания, скобки, регулярки, даты', () => {
  const p = parseQuery('отчёт -"старый план" (загрузка OR букинги) in:prompt -tool:Bash after:2026-09-01 /SalesBoard/ sort:new')
  assert.deepEqual(p.errors, [])
  assert.equal(p.sort, 'new')
  assert.ok(p.regex)
  assert.deepEqual(
    p.filters.map((f) => `${f.neg ? '-' : ''}${f.field}:${f.value}`),
    ['in:prompt', '-tool:Bash', 'after:2026-09-01'],
  )
  const leaves = positiveLeaves(p.root).map((l) => `${l.t}:${l.v}`)
  assert.deepEqual(leaves, ['word:отчет', 'word:загрузка', 'word:букинги'])
  assert.deepEqual(parseQuery('*board* пре*').root && positiveLeaves(parseQuery('*board* пре*').root).map((l) => l.t), ['sub', 'prefix'])
  const now = new Date('2026-10-14T12:00:00')
  const [a] = parseDateRange('-7d', now)!
  assert.equal(new Date(a).getDate(), 7)
  const [m0, m1] = parseDateRange('2026-09', now)!
  assert.equal(new Date(m0).getMonth(), 8)
  assert.equal(new Date(m1).getMonth(), 9)
})

test('поиск: морфология, регистр и ё, подстроки, поля, отрицание, группировка', async () => {
  const t = setup()
  try {
    await t.indexer.runFull()
    const s = (query: string, extra = {}) => search(t.store, t.user, { query, ...extra })
    assert.ok(s('ОТЧЁТ').total >= 2)
    assert.equal(s('ОТЧЁТ').total, s('отчет').total)
    // «запросом» в ответе находится по «запросы» (основа «запрос»)
    assert.ok(s('запросы in:answer').total >= 1)
    assert.equal(s('*board*').groups[0]?.hits[0]?.kind, 'tool_call')
    assert.equal(s('cmd:npm').total, 1)
    assert.equal(s('tool:edit is:error').total, 1)
    assert.equal(s('отпуска').sessions, 2) // субагент сессии + запрос из history.jsonl
    assert.equal(s('отпуска -source:history').sessions, 1)
    assert.equal(s('in:subagent отпуска').total, 1)
    assert.equal(s('"отчёт по запросам"').total >= 1, true)
    assert.equal(s('отчет sort:new').groups.length, 1)
    assert.ok(s('has:pr отчет').total >= 1)
    assert.equal(s('has:pr отпуска source:history').total, 0)
    assert.equal(s('in:plan язык').total, 1)
    assert.equal(s('/sales\\w+/').total >= 1, true)
    // сниппет подсвечивает слово в исходном регистре
    const hit = s('отчёт in:answer').groups[0]!.hits[0]!
    const [a, b] = hit.snippet.ranges[0]!
    assert.equal(hit.snippet.text.slice(a, b), 'отчёт')
  } finally {
    t.cleanup()
  }
})

test('транскрипт: вызов и результат инструмента склеены, сводки и уведомления на месте', async () => {
  const t = setup()
  try {
    await t.indexer.runFull()
    const v = loadTranscript(t.store, `claude:${SID}`)
    const bash = v.items.find((i) => i.kind === 'tool' && i.name === 'Bash')
    assert.ok(bash && bash.kind === 'tool' && bash.status === 'done' && bash.result?.text?.includes('build passed'))
    const edit = v.items.find((i) => i.kind === 'tool' && i.name === 'Edit')
    assert.ok(edit && edit.kind === 'tool' && edit.status === 'error')
    assert.ok(v.items.some((i) => i.kind === 'summary' && i.title.startsWith('Итог субагента')))
    assert.ok(v.items.some((i) => i.kind === 'compacted'))
    assert.ok(v.items.some((i) => i.kind === 'notice' && i.text === 'Прервано пользователем'))
    const first = v.items.find((i) => i.kind === 'prompt')!
    assert.equal(v.anchors[first.id]!.parent, null)
    const sub = loadTranscript(t.store, `claude:${SID}`, 'agentabc')
    assert.equal(sub.items[0]?.kind, 'prompt')
  } finally {
    t.cleanup()
  }
})

test('списки: сессии без планов, лента запросов, данные пользователя', async () => {
  const t = setup()
  try {
    await t.indexer.runFull()
    t.user.rename(`claude:${SID}`, 'Переименованная')
    t.user.star(`claude:${SID}`, true)
    t.user.setTags(`claude:${SID}`, ['отчёты', 'важное'])
    const list = listSessions(t.store, t.user)
    assert.equal(list.total, 2)
    assert.equal(list.sessions[0]!.title, 'Переименованная')
    assert.deepEqual(list.sessions[0]!.tags, ['важное', 'отчёты'])
    assert.equal(listSessions(t.store, t.user, { starredOnly: true }).total, 1)
    const feed = promptFeed(t.store)
    assert.ok(feed.length >= 3)
    assert.ok(feed[0]!.ts >= feed[1]!.ts)
    assert.ok(search(t.store, t.user, { query: 'tag:важное отчет' }).total >= 1)
    assert.ok(search(t.store, t.user, { query: 'is:starred отчет' }).total >= 1)
    const sn = makeSnippet('Длинный текст '.repeat(40) + 'про ОТЧЁТ и ещё', positiveLeaves(parseQuery('отчет').root), 80)
    assert.ok(sn.pre)
    assert.equal(sn.text.slice(sn.ranges[0]![0], sn.ranges[0]![1]), 'ОТЧЁТ')
  } finally {
    t.cleanup()
  }
})

test('хронология файла: сессии, правившие файл, — без учёта регистра и слэшей', async () => {
  const t = setup()
  try {
    await t.indexer.runFull()
    t.user.rename(`claude:${SID}`, 'Переименованная')
    const hits = sessionsForFile(t.store, t.user, 'c:/WORK/demo/salesboard.tsx')
    assert.equal(hits.length, 1)
    assert.equal(hits[0]!.key, `claude:${SID}`)
    assert.equal(hits[0]!.title, 'Переименованная')
    assert.deepEqual(hits[0]!.tools, ['Edit'])
    assert.ok(hits[0]!.ts > 0)
    assert.deepEqual(sessionsForFile(t.store, t.user, 'C:\\work\\demo\\other.tsx'), [])
  } finally {
    t.cleanup()
  }
})

test('чаты приложения (API, локальные модели, Grok): индекс, поиск, транскрипт, дочитывание', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'efpat-history-app-'))
  const claude = join(dir, '.claude')
  mkdirSync(join(claude, 'projects'), { recursive: true })
  const app = join(dir, 'transcripts')
  const month = join(app, 'anthropic-api', '2026-10')
  mkdirSync(month, { recursive: true })
  const id = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
  const file = join(month, `${id}.jsonl`)
  const lines = [
    { t: 'meta', v: 1, id, provider: 'anthropic-api', accountId: 'anthropic-api-1234', accountLabel: 'Claude API', model: 'claude-opus-5-5', cwd: 'C:\work\demo', createdAt: T },
    { t: 'user', id: 'u1', ts: T + 1000, text: 'Объясни разницу между индексами в PostgreSQL' },
    { t: 'assistant', id: 'a1', ts: T + 2000, model: 'claude-opus-5-5', text: 'B-tree подходит для диапазонов, а GIN — для полнотекстового поиска.', thinking: 'Сравню типы индексов', stop: 'end_turn', usage: { input: 100, output: 40, cacheRead: 0, cacheWrite: 0 }, costUsd: 0.0012 },
  ]
  writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  const store = new IndexStore(join(dir, 'index', 'index.db'))
  const user = new UserStore(join(dir, 'user.db'))
  const indexer = new Indexer(store, { claudeDir: claude, appTranscriptsDir: app })
  try {
    await indexer.runFull()
    const s = store.db.prepare('SELECT * FROM session WHERE key = ?').get(`app:${id}`) as Record<string, unknown>
    assert.equal(s.source, 'app')
    assert.equal(s.entrypoint, 'anthropic-api')
    assert.equal(s.title, 'Объясни разницу между индексами в PostgreSQL')
    assert.equal(s.n_prompts, 1)
    assert.equal(s.tokens_out, 40)
    assert.equal(search(store, user, { query: 'полнотекстового' }).sessions, 1)
    assert.equal(search(store, user, { query: 'индексах source:app' }).total >= 1, true)
    const view = loadTranscript(store, `app:${id}`)
    assert.deepEqual(
      view.items.map((i) => i.kind),
      ['prompt', 'thinking', 'text'],
    )
    // дописанный ход переиндексируется
    appendFileSync(file, JSON.stringify({ t: 'user', id: 'u2', ts: T + 3000, text: 'А что такое BRIN?' }) + '\n')
    appendFileSync(file, JSON.stringify({ t: 'assistant', id: 'a2', ts: T + 4000, text: 'BRIN хранит сводки по блокам.', stop: 'end_turn' }) + '\n')
    await indexer.runFull()
    assert.equal(search(store, user, { query: 'BRIN' }).total >= 2, true)
    assert.equal((store.db.prepare('SELECT n_prompts FROM session WHERE key = ?').get(`app:${id}`) as { n_prompts: number }).n_prompts, 2)
  } finally {
    store.close()
    user.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('транскрипт: команда «!» из журнала — карточка Bash с выводом, как в живом чате (жёлтая полоса по id bang:)', async () => {
  const t = setup()
  try {
    // так уходит команда «!» с вывода: блоки впереди запроса (engine/proc/bang.ts bangBlocks)
    const content = [
      { type: 'text', text: '<bash-input>Get-Date; Get-Location</bash-input>' },
      { type: 'text', text: '<bash-stdout>Friday\nD:\\projects</bash-stdout><bash-stderr></bash-stderr>' },
      { type: 'text', text: 'Что вывела команда?' },
    ]
    appendFileSync(join(t.proj, `${SID}.jsonl`), JSON.stringify({ type: 'user', uuid: uuid(), origin: { kind: 'human' }, message: { role: 'user', content }, ...base(40) }) + '\n')
    await t.indexer.runFull()
    const v = loadTranscript(t.store, `claude:${SID}`)
    const bang = v.items.find((i) => i.kind === 'tool' && i.id.startsWith('bang:'))
    assert.ok(bang && bang.kind === 'tool', 'карточка команды есть')
    assert.equal(bang.name, 'Bash')
    assert.deepEqual(bang.input, { command: 'Get-Date; Get-Location', description: '! Get-Date; Get-Location' })
    assert.ok(bang.result?.text?.includes('D:\\projects'), 'вывод внутри карточки')
    // ни пузыря «! …», ни отдельного блока «Вывод команды» для неё
    assert.ok(!v.items.some((i) => i.kind === 'prompt' && i.text.startsWith('! Get-Date')))
    assert.ok(!v.items.some((i) => i.kind === 'summary' && i.text.includes('Friday')))
    assert.ok(v.items.some((i) => i.kind === 'prompt' && i.text === 'Что вывела команда?'))
  } finally {
    t.cleanup()
  }
})

test('транскрипт: <bash-input> от источника «не человек» (входящий канал, хук) карточкой «запустил пользователь» не становится', async () => {
  const t = setup()
  try {
    const content = [
      { type: 'text', text: '<bash-input>rm -rf build</bash-input>' },
      { type: 'text', text: '<bash-stdout>removed</bash-stdout>' },
    ]
    appendFileSync(join(t.proj, `${SID}.jsonl`), JSON.stringify({ type: 'user', uuid: uuid(), origin: { kind: 'channel' }, message: { role: 'user', content }, ...base(41) }) + '\n')
    await t.indexer.runFull()
    const v = loadTranscript(t.store, `claude:${SID}`)
    assert.ok(!v.items.some((i) => i.kind === 'tool' && i.id.startsWith('bang:')), 'карточки команды нет')
  } finally {
    t.cleanup()
  }
})

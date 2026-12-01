import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fillTemplate, renderBar, renderStatusText } from '@efpat/shared/statusFormat'
import {
  AgentPanelService,
  AgentReader,
  EvidenceResolver,
  SessionScanner,
  SkillCatalog,
  TaskDiskReader,
  isCloudPath,
  loadProgress,
  mergeBoards,
  parseFrontmatter,
  parsePlan,
  phaseOf,
  planToView,
  readTaskFlag,
  claudeDirs,
  resolvePlan,
  stateOf,
  tokensOf,
} from './index'

// Случаи перенесены из смоук-тестов расширений (claude-agents-view/tools/smoke.js,
// claude-skills-statusbar/smoke-test.js). Всё — во временных папках, ~/.claude не трогается.

const SAMPLE = [
  '# Заголовок плана',
  '',
  '## Фаза 1 — сервер',
  '',
  '1. Первый пункт с **жирным** и `кодом`',
  '   - создать `src/db/medical.ts` и `migrations/0010_medical.sql`',
  '2. Второй пункт про папку `packages/shared/`',
  '',
  '```sh',
  '- этот пункт внутри кода не считается',
  '```',
  '',
  '## Фаза 2 — клиент',
  '',
  '- [x] Уже сделано',
  '- [ ] Прогнать `npm run typecheck` и `npm test`',
  '- Пункт без единой улики, только слова про подход',
].join('\n')

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

const line = (o: unknown) => JSON.stringify(o) + '\n'
const ts = (ms: number) => new Date(ms).toISOString()

test('план: разбор markdown и извлечение улик', () => {
  const plan = parsePlan('C:/plans/sample.md', 0, SAMPLE, true, 200)
  const tasks = plan.flat.filter((i) => !i.isGroup)
  assert.equal(plan.title, 'Заголовок плана')
  assert.deepEqual(plan.items.map((i) => i.text), ['Фаза 1 — сервер', 'Фаза 2 — клиент'])
  assert.equal(tasks.length, 5)
  assert.ok(!tasks.some((t) => t.text.startsWith('создать')), 'вложенный список не стал пунктом')
  assert.ok(!tasks.some((t) => t.text.includes('внутри кода')), 'пункт из блока кода не взят')
  assert.equal(tasks[0]!.text, 'Первый пункт с жирным и кодом')
  assert.ok(tasks.some((t) => t.fileChecked && t.text === 'Уже сделано'))
  const paths = tasks[0]!.tokens.filter((t) => t.kind === 'path').map((t) => t.text)
  assert.deepEqual(paths, ['src/db/medical.ts', 'migrations/0010_medical.sql'])
  const cmds = tasks[3]!.tokens.filter((t) => t.kind === 'cmd').map((t) => t.text)
  assert.deepEqual(cmds, ['npm run typecheck', 'npm test'])
  assert.equal(tokensOf('домен app.p-cea.life').length, 0, 'домен не принят за файл')
  assert.equal(new Set(plan.flat.map((i) => i.key)).size, plan.flat.length)
})

test('план: улики на синтетическом проекте, ручные отметки, progress.json', async () => {
  const root = tmp('efpat-ak-ev-')
  try {
    const planAt = Date.now()
    const plan = parsePlan(join(root, 'plan.md'), planAt, SAMPLE, true, 200)
    mkdirSync(join(root, 'src', 'db'), { recursive: true })
    mkdirSync(join(root, 'packages', 'shared'), { recursive: true })
    writeFileSync(join(root, 'src', 'db', 'medical.ts'), 'export const x = 1\n')
    writeFileSync(join(root, 'packages', 'shared', 'index.ts'), 'export {}\n')
    const future = new Date(planAt + 60_000)
    utimesSync(join(root, 'src', 'db', 'medical.ts'), future, future)
    utimesSync(join(root, 'packages', 'shared', 'index.ts'), future, future)

    const ev = await resolvePlan(plan, new EvidenceResolver([root], new Set(), new Set(['npm run typecheck && npm test']), planAt))
    const by = (needle: string) => {
      const item = plan.flat.find((t) => !t.isGroup && t.text.includes(needle))!
      return { item, ev: ev.get(item.key)! }
    }
    const first = by('Первый пункт')
    assert.equal(first.ev.done, false, 'один из двух файлов не найден — пункт не сделан')
    assert.equal(first.ev.hits.length, 1)
    assert.equal(first.ev.missingPaths.length, 1)
    assert.equal(by('про папку').ev.done, true, 'в папке свежий файл')
    assert.equal(by('typecheck').ev.done, true, 'команда выполнялась')
    assert.equal(by('Уже сделано').ev.done, true)
    assert.equal(by('без единой улики').ev.done, false)

    // план записан позже файлов — улик нет
    const later = await resolvePlan(plan, new EvidenceResolver([root], new Set(), new Set(), planAt + 5 * 60_000))
    assert.equal(later.get(by('про папку').item.key)!.done, false)

    // ручные отметки поверх улик
    const autoDone = by('про папку').item
    const autoOpen = by('без единой улики').item
    assert.equal(stateOf(autoDone, new Map(), ev, true), 'auto-done')
    assert.equal(stateOf(autoDone, new Map([[autoDone.key, 'open']]), ev, true), 'manual-open')
    assert.equal(stateOf(autoOpen, new Map([[autoOpen.key, 'done']]), ev, true), 'manual-done')
    const view = planToView(plan, ev, new Map([[autoOpen.key, 'done']]), true)
    assert.deepEqual(view.progress, { done: 4, total: 5, auto: 3, manual: 1 })
    assert.equal(view.items[0]!.done, 1)
    assert.equal(view.items[0]!.total, 2)
    assert.equal(planToView(plan, ev, new Map(), false).progress.done, 0, 'autoCheck=false обнуляет авто')

    // отметки самой сессии сильнее эвристик
    writeFileSync(
      join(root, 'plan.progress.json'),
      JSON.stringify({ done: [{ text: 'Пункт без единой улики', note: 'сделал вручную' }], notDone: [{ text: 'Прогнать' }] }),
    )
    const progress = await loadProgress(join(root, 'plan.md'))
    const ev2 = await resolvePlan(plan, new EvidenceResolver([root], new Set(), new Set(['npm run typecheck && npm test']), planAt, progress))
    assert.equal(ev2.get(autoOpen.key)!.done, true)
    assert.match(ev2.get(autoOpen.key)!.reason ?? '', /сделал вручную/)
    assert.equal(ev2.get(by('typecheck').item.key)!.done, false, 'notDone перебивает выполненную команду')
    writeFileSync(join(root, 'plan.progress.json'), '{битый')
    assert.equal(await loadProgress(join(root, 'plan.md')), undefined)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('улики: облачные папки на диске не проверяются', () => {
  assert.equal(isCloudPath('C:\\Users\\k\\Nextcloud\\Projects'), true)
  assert.equal(isCloudPath('C:/Users/k/Nextcloud2/x'), true)
  // macOS: File Provider и iCloud
  assert.equal(isCloudPath('/Users/k/Library/CloudStorage/OneDrive-Contoso/Projects'), true)
  assert.equal(isCloudPath('/Users/k/Library/Mobile Documents/com~apple~CloudDocs/x'), true)
  assert.equal(isCloudPath('/Users/k/work/storage/x'), false)
  assert.equal(isCloudPath('C:\\Users\\k\\OneDrive - Contoso\\Desktop'), true)
  assert.equal(isCloudPath('C:\\Users\\k\\apps\\onedrive-tool\\x'), false)
  assert.equal(isCloudPath('C:\\Users\\k\\reports'), false)
})

/** Синтетический ~/.claude с одной сессией: задачи обеих семей, субагенты, план. */
function fakeClaude(now: number) {
  const root = tmp('efpat-ak-claude-')
  const dirs = claudeDirs(root)
  const proj = join(dirs.projects, 'C--work-proj')
  const sid = '11111111-2222-3333-4444-555555555555'
  const file = join(proj, sid + '.jsonl')
  const sub = join(proj, sid, 'subagents')
  mkdirSync(sub, { recursive: true })
  mkdirSync(join(sub, 'workflows', 'wf_abc'), { recursive: true })
  mkdirSync(dirs.plans, { recursive: true })
  const planPath = join(dirs.plans, 'calm-test-plan.md')
  writeFileSync(planPath, SAMPLE)
  utimesSync(planPath, new Date(now - 3600_000), new Date(now - 3600_000))
  const rows = [
    { type: 'user', cwd: 'C:\\work\\proj', sessionId: sid, timestamp: ts(now - 600_000), message: { role: 'user', content: 'Сделай задачу' } },
    // план сессии (до задач: иначе фаза — «планирование»)
    { type: 'attachment', timestamp: ts(now - 595_000), attachment: { type: 'plan_file_reference', planFilePath: planPath, planContent: SAMPLE } },
    // TaskCreate: id задачи приходит только в результате
    { type: 'assistant', timestamp: ts(now - 590_000), message: { content: [{ type: 'tool_use', id: 'tu1', name: 'TaskCreate', input: { subject: 'Первая', activeForm: 'Делаю первую' } }] } },
    { type: 'user', timestamp: ts(now - 589_000), toolUseResult: { task: { id: '1', subject: 'Первая' } }, message: { content: [{ type: 'tool_result', tool_use_id: 'tu1' }] } },
    { type: 'assistant', timestamp: ts(now - 588_000), message: { content: [{ type: 'tool_use', id: 'tu2', name: 'TaskCreate', input: { subject: 'Вторая' } }] } },
    { type: 'user', timestamp: ts(now - 587_000), toolUseResult: { task: { subject: 'Вторая', id: '2' } }, message: { content: [{ type: 'tool_result', tool_use_id: 'tu2' }] } },
    { type: 'assistant', timestamp: ts(now - 586_000), message: { content: [{ type: 'tool_use', id: 'tu3', name: 'TaskCreate', input: { subject: 'Лишняя' } }] } },
    { type: 'user', timestamp: ts(now - 585_000), toolUseResult: { task: { id: '3' } }, message: { content: [{ type: 'tool_result', tool_use_id: 'tu3' }] } },
    // в работу, удаление, отклонённое обновление
    { type: 'assistant', timestamp: ts(now - 580_000), message: { content: [{ type: 'tool_use', id: 'tu4', name: 'TaskUpdate', input: { taskId: '1', status: 'in_progress' } }] } },
    { type: 'user', timestamp: ts(now - 579_000), toolUseResult: { success: true, taskId: '1' }, message: { content: [{ type: 'tool_result', tool_use_id: 'tu4' }] } },
    { type: 'assistant', timestamp: ts(now - 578_000), message: { content: [{ type: 'tool_use', id: 'tu5', name: 'TaskUpdate', input: { taskId: '3', status: 'deleted' } }] } },
    { type: 'user', timestamp: ts(now - 577_000), toolUseResult: { success: true, taskId: '3' }, message: { content: [{ type: 'tool_result', tool_use_id: 'tu5' }] } },
    { type: 'assistant', timestamp: ts(now - 576_000), message: { content: [{ type: 'tool_use', id: 'tu6', name: 'TaskUpdate', input: { taskId: '2', status: 'completed' } }] } },
    { type: 'user', timestamp: ts(now - 575_000), toolUseResult: { success: false, taskId: '2' }, message: { content: [{ type: 'tool_result', tool_use_id: 'tu6' }] } },
    // правка файла
    { type: 'assistant', timestamp: ts(now - 560_000), message: { content: [{ type: 'tool_use', id: 'tu7', name: 'Edit', input: { file_path: 'C:\\work\\proj\\migrations\\0010_medical.sql' } }] } },
    // запуск двух субагентов и завершение одного
    { type: 'user', timestamp: ts(now - 500_000), toolUseResult: { isAsync: true, status: 'async_launched', agentId: 'aaa', description: 'Найти файлы', resolvedModel: 'claude-sonnet-5' }, message: { content: [{ type: 'tool_result', tool_use_id: 'tu8' }] } },
    { type: 'user', timestamp: ts(now - 499_000), toolUseResult: { isAsync: true, status: 'async_launched', agentId: 'bbb', description: 'Проверить тесты' }, message: { content: [{ type: 'tool_result', tool_use_id: 'tu9' }] } },
    { type: 'queue-operation', timestamp: ts(now - 300_000), content: '<task-notification><task-id>aaa</task-id><status>completed</status><summary>Нашёл 3 файла</summary></task-notification>' },
    // последний ответ основной ветки: контекст
    { type: 'assistant', timestamp: ts(now - 200_000), message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Готово' }], usage: { input_tokens: 1000, cache_read_input_tokens: 99_000, cache_creation_input_tokens: 0, output_tokens: 10 } } },
  ]
  writeFileSync(file, rows.map(line).join(''))
  writeFileSync(
    join(sub, 'agent-aaa.jsonl'),
    line({ type: 'user', isSidechain: true, agentId: 'aaa', timestamp: ts(now - 499_000), message: { content: 'Найди файлы проекта' } }) +
      line({ type: 'assistant', isSidechain: true, attributionAgent: 'Explore', timestamp: ts(now - 310_000), message: { model: 'claude-sonnet-5', content: [{ type: 'text', text: 'Нашёл 3 файла' }], usage: { input_tokens: 5000 } } }),
  )
  writeFileSync(
    join(sub, 'agent-bbb.jsonl'),
    line({ type: 'user', isSidechain: true, timestamp: ts(now - 498_000), message: { content: 'Прогони тесты' } }) +
      line({ type: 'assistant', isSidechain: true, timestamp: ts(now - 30_000), message: { model: 'claude-haiku-4-5', content: [{ type: 'tool_use', id: 'x', name: 'Bash', input: { command: 'npm test' } }] } }),
  )
  writeFileSync(join(sub, 'agent-bbb.meta.json'), JSON.stringify({ agentType: 'general-purpose', description: 'из meta' }))
  writeFileSync(
    join(sub, 'workflows', 'wf_abc', 'agent-ccc.jsonl'),
    line({ type: 'assistant', isSidechain: true, timestamp: ts(now - 20_000), message: { content: [{ type: 'text', text: 'шаг готов' }] } }),
  )
  writeFileSync(join(sub, 'workflows', 'wf_abc', 'journal.jsonl'), line({ type: 'started' }))
  writeFileSync(join(sub, 'agent-empty.jsonl'), '')
  return { root, dirs, sid, file, planPath }
}

test('сессия: задачи Task*, субагенты, фаза, флаг', async () => {
  const now = Date.now()
  const f = fakeClaude(now)
  try {
    const scan = await new SessionScanner().scan(f.file)
    const board = mergeBoards(f.sid, await new TaskDiskReader().read(join(f.dirs.tasks, f.sid)), scan.tasks, true)!
    assert.deepEqual(
      board.tasks.map((t) => [t.id, t.status, t.subject]),
      [
        ['1', 'in_progress', 'Первая'],
        ['2', 'pending', 'Вторая'],
      ],
      'удалённая задача ушла, отклонённое обновление не применилось',
    )
    assert.equal(board.deleted.length, 1)
    assert.equal(scan.planFilePath, f.planPath)
    assert.equal(scan.tasks.pendingCreates.size, 0, 'все создания задач дошли до результата')

    const agents = await new AgentReader().read(f.file, f.sid, 'т', scan, { stalledMs: 300_000, showFinished: true, finishedWindowMs: 3600_000, aliveWindowMs: 86400_000, now })
    const byId = new Map(agents.map((a) => [a.id, a]))
    assert.equal(byId.get('aaa')!.status, 'finished')
    assert.equal(byId.get('aaa')!.statusNote, 'Нашёл 3 файла')
    assert.equal(byId.get('aaa')!.agentType, 'Explore')
    assert.equal(byId.get('bbb')!.status, 'running')
    assert.equal(byId.get('bbb')!.currentTool, 'Bash')
    assert.equal(byId.get('bbb')!.description, 'Проверить тесты', 'описание из запуска важнее meta.json')
    assert.equal(byId.get('ccc')!.workflow, 'wf_abc')
    assert.ok(!byId.has('empty'), 'пустой транскрипт пропущен')
    assert.equal(agents[0]!.status, 'running', 'работающие — наверху')

    assert.equal(phaseOf(board, scan.tasks, scan.planAt, true), 'working')
    assert.deepEqual(await readTaskFlag(f.dirs), { enabled: false })
    writeFileSync(f.dirs.settings, JSON.stringify({ env: { CLAUDE_CODE_ENABLE_TODO_TOOLS: 'true' } }))
    assert.equal((await readTaskFlag(f.dirs)).enabled, true)
  } finally {
    rmSync(f.root, { recursive: true, force: true })
  }
})

test('субагенты: отработавшие раньше окна — с пометкой earlier, старый молчащий — остановлен, а не завис', async () => {
  const now = Date.now()
  const f = fakeClaude(now)
  try {
    const scan = await new SessionScanner().scan(f.file)
    const reader = new AgentReader()
    const opts = (at: number, keepEarlier?: boolean) => ({ stalledMs: 300_000, showFinished: true, finishedWindowMs: 3600_000, aliveWindowMs: 86400_000, now: at, keepEarlier })

    // через 2 часа: завершённый и остановившийся — за окном, молчащий с открытым инструментом — «завис» и на виду
    const later = now + 2 * 3600_000
    assert.deepEqual((await reader.read(f.file, f.sid, 'т', scan, opts(later))).map((a) => a.id), ['bbb'], 'без keepEarlier — как раньше')
    const kept = await reader.read(f.file, f.sid, 'т', scan, opts(later, true))
    assert.deepEqual(
      kept.map((a) => [a.id, a.status, !!a.earlier]),
      [
        ['bbb', 'stalled', false],
        ['ccc', 'idle', true],
        ['aaa', 'finished', true],
      ],
      'на виду — первыми, отработавшие раньше — в конце, свежие первыми',
    )

    // через двое суток транскрипты старше окна «живых»: без keepEarlier их нет, с ним — все отработавшие, никто не «завис»
    const days = now + 2 * 86400_000
    assert.equal((await reader.read(f.file, f.sid, 'т', scan, opts(days))).length, 0)
    const old = await reader.read(f.file, f.sid, 'т', scan, opts(days, true))
    assert.equal(old.length, 3)
    assert.ok(old.every((a) => a.earlier))
    assert.equal(old.find((a) => a.id === 'bbb')!.status, 'stopped')
  } finally {
    rmSync(f.root, { recursive: true, force: true })
  }
})

test('задачи TodoWrite: снимки, пустое напоминание не стирает доску, файлы с диска', async () => {
  const root = tmp('efpat-ak-todo-')
  try {
    const file = join(root, 's.jsonl')
    const t0 = Date.now() - 100_000
    writeFileSync(
      file,
      [
        { type: 'assistant', timestamp: ts(t0), message: { content: [{ type: 'tool_use', id: 'a', name: 'TodoWrite', input: { todos: [{ content: 'Один', status: 'in_progress', activeForm: 'Делаю один' }, { content: 'Два', status: 'pending' }] } }] } },
        { type: 'attachment', timestamp: ts(t0 + 1000), attachment: { type: 'todo_reminder', content: [], itemCount: 0 } },
        { type: 'user', timestamp: ts(t0 + 2000), toolUseResult: { oldTodos: [], newTodos: [{ content: 'Один', status: 'completed' }, { content: 'Два', status: 'in_progress' }] }, message: { content: [{ type: 'tool_result', tool_use_id: 'zz' }] } },
      ]
        .map(line)
        .join(''),
    )
    const scan = await new SessionScanner().scan(file)
    const tasks = [...scan.tasks.tasks.values()]
    assert.equal(scan.tasks.family, 'todo')
    assert.deepEqual(tasks.map((t) => [t.subject, t.status]), [
      ['Один', 'completed'],
      ['Два', 'in_progress'],
    ])
    assert.ok(tasks[0]!.startedAt && tasks[0]!.completedAt, 'время начала переносится со старой версии')

    // слияние с диском: у завершённой сессии журнал — единственный свидетель
    const dir = join(root, 'tasks')
    mkdirSync(dir)
    writeFileSync(join(dir, '1.json'), JSON.stringify({ id: '1', subject: 'С диска', status: 'completed', blocks: [], blockedBy: [] }))
    writeFileSync(join(dir, '2.json'), '{недописан')
    writeFileSync(join(dir, '.highwatermark'), '3')
    const disk = await new TaskDiskReader().read(dir)
    assert.equal(disk!.stale, true)
    assert.equal(disk!.highwatermark, 3)
    assert.equal(disk!.tasks.length, 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('панель целиком: AgentPanelService на синтетическом ~/.claude', async () => {
  const now = Date.now()
  const f = fakeClaude(now)
  try {
    const svc = new AgentPanelService({ claudeDir: f.root, overrides: () => new Map(), titleOf: () => 'Тестовая' })
    const p = await svc.panel({ sessionId: f.sid, folders: [] })
    assert.equal(p.file, f.file)
    assert.equal(p.title, 'Тестовая')
    assert.equal(p.live, true)
    assert.equal(p.phase, 'working')
    assert.equal(p.agents.length, 3)
    assert.equal(p.board!.tasks.length, 2)
    assert.equal(p.plan!.title, 'Заголовок плана')
    assert.equal(p.plan!.progress.total, 5)
    assert.equal(p.context!.usedTokens, 100_000)
    assert.equal(p.context!.windowTokens, 1_000_000)
    assert.equal(p.context!.percent, 10)
    const none = await svc.panel({ sessionId: '99999999-0000-0000-0000-000000000000' })
    assert.match(none.note ?? '', /ещё не появился/)
    const all = await svc.allAgents()
    assert.equal(all.length, 3)
  } finally {
    rmSync(f.root, { recursive: true, force: true })
  }
})

test('скилы: frontmatter, листинг из журнала, проблемы', async () => {
  // трудные случаи разбора
  const fm = (s: string) => parseFrontmatter('---\n' + s + '\n---\nТекст')
  assert.equal(fm('description: Простое описание').fields.description, 'Простое описание')
  assert.equal(fm('description: >\n  Первая строка\n  вторая строка\nlicense: MIT').fields.description, 'Первая строка вторая строка')
  assert.equal(fm('description: |\n  строка 1\n  строка 2').fields.description, 'строка 1\nстрока 2')
  assert.equal(fm('description: "С кавычкой \\" и двоеточием: внутри"').fields.description, 'С кавычкой " и двоеточием: внутри')
  assert.equal(fm("description: 'It''s fine: ok'").fields.description, "It's fine: ok")
  assert.equal(fm('description: Путь C:\\x\\_artifacts\\: отчёт').yamlBroken, true)
  assert.equal(fm('description: время 10:30 без пробела').yamlBroken, false)
  assert.equal(fm('description: Тег C#7 не комментарий, а #комментарий').fields.description, 'Тег C#7 не комментарий, а')
  assert.deepEqual(fm('allowed-tools:\n  - Bash\n  - Read').fields['allowed-tools'], ['Bash', 'Read'])
  assert.equal(parseFrontmatter('\uFEFF---\r\ndescription: CRLF и BOM\r\n---\r\n').fields.description, 'CRLF и BOM')

  const root = tmp('efpat-ak-skills-')
  try {
    const dirs = claudeDirs(root)
    const home = join(root, 'home')
    const mk = (name: string, text: string) => {
      mkdirSync(join(dirs.skills, name), { recursive: true })
      writeFileSync(join(dirs.skills, name, 'SKILL.md'), text)
    }
    mk('good', '---\nname: good\ndescription: Хороший скил\n---\n# Хороший')
    mk('broken', '---\nname: broken\ndescription: Отчёт в \\_artifacts\\: файл\n---\n# Аудит артефактов\n')
    mk('manual', '---\nname: manual\ndescription: Только руками\ndisable-model-invocation: true\n---\n')
    mkdirSync(join(dirs.skills, 'synced', 'b1', 'docs'), { recursive: true })
    writeFileSync(join(dirs.skills, 'synced', 'b1', 'manifest.json'), JSON.stringify({ skills: [{ name: 'docs', skillId: 'docs', description: 'Документы', source: 'anthropic' }] }))
    // журнал последней сессии домашней папки: листинг, который видит модель
    const proj = join(dirs.projects, home.replace(/[^A-Za-z0-9]/g, '-'))
    mkdirSync(proj, { recursive: true })
    writeFileSync(
      join(proj, 's1.jsonl'),
      line({
        type: 'attachment',
        timestamp: '2026-10-14T10:00:00.000Z',
        version: '2.1.299',
        attachment: {
          type: 'skill_listing',
          isInitial: true,
          names: ['good', 'broken', 'anthropic-skills:docs', 'loop', 'plug:thing'],
          content: '- good: Хороший скил\n- broken: Аудит артефактов\n- anthropic-skills:docs: Документы\n- loop: Повторять\n- plug:thing: Плагин',
        },
      }),
    )
    const snap = await new SkillCatalog({ claudeDir: root }).collect({ home })
    const by = new Map(snap.skills.map((s) => [s.name, s]))
    assert.equal(snap.counts.count, 6)
    assert.equal(by.get('loop')!.source, 'builtin')
    assert.equal(by.get('plug:thing')!.source, 'plugin')
    assert.equal(by.get('anthropic-skills:docs')!.source, 'claudeai')
    assert.equal(by.get('anthropic-skills:docs')!.origin, 'Anthropic')
    assert.equal(by.get('broken')!.problems.length, 1)
    assert.equal(by.get('broken')!.seenDescription, 'Аудит артефактов', 'что видит Claude — из журнала')
    assert.equal(by.get('manual')!.inSession, false)
    assert.equal(by.get('manual')!.notes.length, 0, 'ручной скил не жалуется на отсутствие в сессии')
    assert.equal(by.get('good')!.problems.length, 0)
    assert.equal(snap.counts.problems, 1)
    assert.equal(snap.session!.version, '2.1.299')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('строка состояния: шаблон, необязательные группы, шкала', () => {
  assert.equal(fillTemplate('a[ · {x}%][ · {y}]', { x: '5', y: '' }), 'a · 5%')
  assert.equal(fillTemplate('{z} {x}', { x: '0' }), '{z} 0', 'неизвестная переменная остаётся, ноль — не пусто')
  assert.equal(renderBar(1, { barWidth: 8 }), '▰▱▱▱▱▱▱▱', 'ненулевой расход — минимум одна ячейка')
  assert.equal(renderBar(99, { barWidth: 8 }), '▰▰▰▰▰▰▰▱', 'неполное окно — минимум одна пустая')
  const text = renderStatusText({ model: 'claude-opus-5-5', effort: 'high', usedTokens: 250_000, windowTokens: 1_000_000 }, { preset: 'bar' })
  assert.equal(text, '$(circle-outline) Opus 5.5·high ▰▰▱▱▱▱▱▱ 25%')
  const full = renderStatusText({ model: 'claude-sonnet-5', usedTokens: 950_000, windowTokens: 1_000_000 }, { preset: 'full' })
  assert.equal(full, '$(error) Sonnet 5 · 950k/1m · 95% · осталось 50k', 'пустой effort убирает группу целиком')
})

// Снимки экрана для «Справка → Руководство» (packages/app/src/renderer/src/help/public/img/<язык>/). Окно — собранный
// out/; агент на снимках — на ключе Claude API (вход по подписке не нужен).
//   npm run guide:shots                                   — RU и EN
//   node --import tsx e2e/guide-shots.ts --lang ru [--only chat-feed,stats] [--keep]
// Всё во временной папке (как в e2e): журналы, данные приложения, рабочая область, поддельный GitLab. Переписка
// в чатах подставлена в ленту окна событиями (без модели и сети); кнопки, меню, окна и карточки — настоящие.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Locator, type Page } from 'playwright'
import { FAKE_GITLAB, FAKE_GITLAB_TOKEN, startFakeGitLab } from '../packages/git/src/forge/testing'
import { removeTmp } from './tmp'
import { ELECTRON } from './electronPath'
import { DOC_START } from './keys'

const ROOT = resolve(import.meta.dirname, '..')
const args = process.argv.slice(2)
const opt = (name: string) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined)
const LANG = (opt('lang') ?? 'ru') as 'ru' | 'en'
const ONLY = opt('only')?.split(',')
const KEEP = args.includes('--keep')
const OUT = join(ROOT, 'packages', 'app', 'src', 'renderer', 'src', 'help', 'public', 'img', LANG)
/** страница в CSS-пикселях и масштаб снимка (×2: текст чёткий на экранах с масштабом; руководство показывает снимок вдвое меньше) */
/** папка проекта на снимках: в карточках инструментов вместо настоящей временной */
const DISPLAY = String.raw`C:\Projects\sales-report`
const W = 1280
const H = 800
const SCALE = 2

function assertSafe(...paths: string[]): void {
  const tmp = realpathSync(tmpdir()).toLowerCase()
  for (const p of paths) if (!realpathSync(p).toLowerCase().startsWith(tmp)) throw new Error(`guide-shots: путь вне временной папки — ${p}`)
}

const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, stdio: 'pipe' }).toString().trim()
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// --- тексты сцен на языке снимков ---
const TX = {
  ru: {
    readme: '# Отчёт по продажам\n\nСкрипт `report.py` собирает отчёт по выгрузке `data/sales.csv` и пишет `report.html`.\n',
    pageTitle: 'Продажи за октябрь',
    pageRows: [
      ['Север', '1 240 000'],
      ['Юг', '980 500'],
      ['Запад', '1 105 300'],
    ],
    pageHead: ['Регион', 'Сумма, ₽'],
    chat1: 'Итоги по регионам',
    p1: 'Добавь в отчёт итоги по регионам и покажи их таблицей в report.html',
    think1: 'Нужно посмотреть, как report.py читает выгрузку, и добавить группировку по полю region.',
    a1: 'Посмотрю, как устроен отчёт.',
    a2: 'Готово. В `report.py` добавлена функция `totals_by_region()`, `build()` теперь возвращает итоги по регионам, а `report.html` показывает их таблицей.\n\nПроверить: `python -m pytest -q`.',
    p2: 'Запусти тесты',
    bashDesc: 'Запуск тестов',
    a3: 'Все 6 тестов прошли.',
    chat2: 'Отправка ветки на сервер',
    p4: 'Отправь ветку feature/regions на сервер',
    a4: 'Отправляю ветку.',
    pushDesc: 'Отправка ветки на сервер',
    chat3: 'Обзор тестов',
    p5: 'Каких тестов не хватает в проекте?',
    a5: 'Не хватает тестов на пустую выгрузку и на регион без продаж. Предлагаю добавить два теста в `tests/test_report.py`.',
    draft: 'Проверь, что отчёт собирается на свежей выгрузке, и пришли итог',
    instruction: 'Отвечай кратко. К каждой правке кода добавляй тест.',
    budgetMsg: 'Добавь в отчёт график по месяцам',
    jiraSummary: 'Итоги по регионам в отчёте продаж',
    jiraDesc: 'В ежемесячный отчёт по продажам нужно добавить итоги по регионам: таблица в report.html и проверка, что сумма по регионам равна общему итогу.',
    jiraComments: [
      { author: 'Анна Смирнова', created: '2026-11-04T10:12:00.000+0300', body: 'Регионы берём из колонки region выгрузки, пустой регион — «Без региона».' },
      { author: 'Илья Орлов', created: '2026-11-05T15:40:00.000+0300', body: 'Порядок регионов — по убыванию суммы.' },
    ],
    jiraLink: { type: 'relates to', key: 'SALES-40', summary: 'Выгрузка продаж в CSV', status: 'Done' },
    sessions: [
      { title: 'Итоги по регионам', prompt: 'Добавь в отчёт итоги по регионам', answer: 'Готово: итоги по регионам добавлены в отчёт.' },
      { title: 'Ускорить загрузку CSV', prompt: 'Отчёт долго читает выгрузку — ускорь загрузку CSV', answer: 'Чтение переведено на потоковый разбор, отчёт строится в 4 раза быстрее.' },
      { title: 'Разбор падения тестов в CI', prompt: 'Почему в CI падает test_totals?', answer: 'Тест сравнивал суммы с плавающей точкой без допуска; исправлено.' },
      { title: 'Черновик письма о сроках отчёта', prompt: 'Набросай письмо команде о сроках месячного отчёта', answer: 'Черновик письма: отчёт за октябрь будет готов к 5 ноября.' },
    ],
    query: 'отчёт',
    commitMsg: 'Итоги по регионам в отчёте',
    lineComment: 'Давайте назовём это totalsByRegion, как в остальном коде.',
    agentName: 'Сводка по проекту Jira',
    agentQuestion: 'Вопрос по Jira',
    specName: 'платежи-ФС.md',
    promptTitle: 'Проверить по чек-листу ФС',
    sectionTitle: 'Аналитика ФС',
    qbLabel: 'Дальше',
    qbText: 'Продолжай с того места, где остановился.',
    promptText: 'Проверь фрагмент по чек-листу функциональной спецификации: у каждого шага есть исполнитель, входные данные, результат и обработка ошибок; поля ссылаются на раздел «Модель данных». Ответь таблицей: пункт — есть / нет — что дописать.',
    spec: [
      '# Платежи: функциональная спецификация',
      '',
      '## 3.2. Подтверждение платежа',
      '',
      'Пользователь проверяет сумму и получателя и нажимает «Подтвердить».',
      'Система отправляет платёж в банк и показывает статус «В обработке».',
      'Если банк не ответил за 30 секунд, система повторяет запрос.',
      'После ответа банка пользователь получает квитанцию на почту.',
      '',
      '## 3.3. Отмена платежа',
      '',
      'Платёж можно отменить, пока он в статусе «В обработке».',
    ].join('\n'),
    agentConfirm: 'Сводка в Teams с проверкой',
    confirmLabel: 'Проверить перед отправкой',
    labIssues: [
      ['SALES-41', 'Выгрузка продаж по регионам', 'In Progress'],
      ['SALES-42', 'Итоги по регионам в отчёте', 'In Progress'],
      ['SALES-43', 'Ускорить чтение CSV', 'Done'],
      ['SALES-44', 'Письмо команде о сроках отчёта', 'Open'],
      ['SALES-45', 'Тест итогов падает в CI', 'Done'],
    ],
  },
  en: {
    readme: '# Sales report\n\n`report.py` builds the report from `data/sales.csv` and writes `report.html`.\n',
    pageTitle: 'October sales',
    pageRows: [
      ['North', '1,240,000'],
      ['South', '980,500'],
      ['West', '1,105,300'],
    ],
    pageHead: ['Region', 'Amount, $'],
    chat1: 'Totals by region',
    p1: 'Add totals by region to the report and show them as a table in report.html',
    think1: 'I need to see how report.py reads the export and add grouping by the region field.',
    a1: "Let me look at how the report is built.",
    a2: 'Done. `report.py` now has `totals_by_region()`, `build()` returns totals by region, and `report.html` shows them as a table.\n\nTo check: `python -m pytest -q`.',
    p2: 'Run the tests',
    bashDesc: 'Run the tests',
    a3: 'All 6 tests passed.',
    chat2: 'Push the branch',
    p4: 'Push the feature/regions branch to the server',
    a4: 'Pushing the branch.',
    pushDesc: 'Push the branch to the server',
    chat3: 'Test review',
    p5: 'Which tests is the project missing?',
    a5: 'Tests for an empty export and for a region without sales are missing. I suggest adding two tests to `tests/test_report.py`.',
    draft: 'Check that the report builds on a fresh export and send me the result',
    instruction: 'Keep answers short. Add a test to every code change.',
    budgetMsg: 'Add a monthly chart to the report',
    jiraSummary: 'Totals by region in the sales report',
    jiraDesc: 'Add totals by region to the monthly sales report: a table in report.html and a check that the regional totals add up to the grand total.',
    jiraComments: [
      { author: 'Anna Smith', created: '2026-11-04T10:12:00.000+0300', body: 'Take regions from the region column of the export; an empty region is "No region".' },
      { author: 'Ilya Orlov', created: '2026-11-05T15:40:00.000+0300', body: 'Order regions by amount, largest first.' },
    ],
    jiraLink: { type: 'relates to', key: 'SALES-40', summary: 'Sales export to CSV', status: 'Done' },
    sessions: [
      { title: 'Totals by region', prompt: 'Add totals by region to the report', answer: 'Done: totals by region are in the report.' },
      { title: 'Faster CSV loading', prompt: 'The report reads the export slowly — speed up CSV loading', answer: 'Reading now streams the file; the report builds 4 times faster.' },
      { title: 'Why tests fail in CI', prompt: 'Why does test_totals fail in CI?', answer: 'The test compared floating-point sums without a tolerance; fixed.' },
      { title: 'Draft email about report dates', prompt: 'Draft an email to the team about the monthly report deadline', answer: 'Draft: the October report will be ready by November 5.' },
    ],
    query: 'report',
    commitMsg: 'Totals by region in the report',
    lineComment: "Let's call it totalsByRegion, like the rest of the code.",
    agentName: 'Jira project summary',
    agentQuestion: 'Jira question',
    specName: 'payments-FS.md',
    promptTitle: 'Check against the FS checklist',
    sectionTitle: 'FS analysis',
    qbLabel: 'Go on',
    qbText: 'Continue from where you stopped.',
    promptText: 'Check the fragment against the functional specification checklist: every step has an actor, inputs, a result and error handling; fields refer to the "Data model" section. Answer as a table: item, present or missing, what to add.',
    spec: [
      '# Payments: functional specification',
      '',
      '## 3.2. Payment confirmation',
      '',
      'The user checks the amount and the payee and clicks "Confirm".',
      'The system sends the payment to the bank and shows the status "Processing".',
      'If the bank does not answer within 30 seconds, the system retries the request.',
      'After the bank answers, the user gets a receipt by email.',
      '',
      '## 3.3. Payment cancellation',
      '',
      'A payment can be cancelled while it is "Processing".',
    ].join('\n'),
    agentConfirm: 'Teams digest with a check',
    confirmLabel: 'Check before sending',
    labIssues: [
      ['SALES-41', 'Sales export by region', 'In Progress'],
      ['SALES-42', 'Totals by region in the report', 'In Progress'],
      ['SALES-43', 'Faster CSV loading', 'Done'],
      ['SALES-44', 'Email the team about report dates', 'Open'],
      ['SALES-45', 'Totals test fails in CI', 'Done'],
    ],
  },
}[LANG]

const REPORT_OLD = `import csv


def load(path):
    with open(path, encoding="utf-8") as f:
        return list(csv.DictReader(f))


def build(rows):
    total = sum(float(r["amount"]) for r in rows)
    return {"total": total}
`
const REPORT_NEW_PART = `def totals_by_region(rows):
    out = {}
    for r in rows:
        out[r["region"]] = out.get(r["region"], 0) + float(r["amount"])
    return dict(sorted(out.items(), key=lambda kv: -kv[1]))


def build(rows):
    total = sum(float(r["amount"]) for r in rows)
    return {"total": total, "regions": totals_by_region(rows)}
`

function page(): string {
  const rows = TX.pageRows.map(([a, b]) => `      <tr><td>${a}</td><td class="num">${b}</td></tr>`).join('\n')
  return `<!doctype html>
<html lang="${LANG}">
<head>
  <meta charset="utf-8">
  <title>${TX.pageTitle}</title>
  <style>
    body { font: 15px/1.5 "Segoe UI", sans-serif; margin: 32px; color: #1f2937; background: #fff; }
    h1 { font-weight: 600; margin: 0 0 16px; }
    table { border-collapse: collapse; min-width: 360px; }
    th, td { border-bottom: 1px solid #e5e7eb; padding: 8px 14px; text-align: left; }
    th { background: #f3f4f6; }
    .num { text-align: right; font-variant-numeric: tabular-nums; }
  </style>
</head>
<body>
  <h1>${TX.pageTitle}</h1>
  <table>
    <thead><tr><th>${TX.pageHead[0]}</th><th class="num">${TX.pageHead[1]}</th></tr></thead>
    <tbody>
${rows}
    </tbody>
  </table>
</body>
</html>
`
}

/** Рабочая область: репозиторий «sales-report» с удалённым на «gitlab.example.com» (поддельный сервер узнаёт этот ssh-хост). */
function writeWorkspace(repo: string): void {
  mkdirSync(join(repo, 'tests'), { recursive: true })
  mkdirSync(join(repo, 'data'), { recursive: true })
  writeFileSync(join(repo, 'README.md'), TX.readme)
  writeFileSync(join(repo, 'report.py'), REPORT_OLD)
  writeFileSync(join(repo, 'report.html'), page())
  writeFileSync(join(repo, 'tests', 'test_report.py'), 'from report import build\n\n\ndef test_total():\n    assert build([{"amount": "2", "region": "N"}])["total"] == 2\n')
  writeFileSync(join(repo, 'data', 'sales.csv'), 'date,region,amount\n2026-10-01,North,1200\n2026-10-02,South,800\n')
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.name', 'Guide')
  git(repo, 'config', 'user.email', 'guide@example.invalid')
  git(repo, 'config', 'core.autocrlf', 'false')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'Sales report')
  git(repo, 'remote', 'add', 'origin', `git@gitlab.example.com:${FAKE_GITLAB.project}.git`)
}

/** Журналы прошлых сессий Claude Code — для «Чатов», поиска и транскрипта. */
function writeSessions(claude: string, cwd: string): string[] {
  const proj = join(claude, 'projects', 'C--guide-sales-report')
  mkdirSync(proj, { recursive: true })
  const ids: string[] = []
  TX.sessions.forEach((s, n) => {
    const sid = `5a1e5000-0000-4000-8000-00000000000${n}`
    ids.push(sid)
    const t0 = Date.now() - (n + 1) * 26 * 3_600_000
    const base = (dt: number) => ({ sessionId: sid, cwd, version: '2.1.290', entrypoint: 'cli', gitBranch: 'main', timestamp: new Date(t0 + dt * 1000).toISOString(), userType: 'external' })
    const recs = [
      { type: 'user', uuid: `b000000${n}-0000-4000-8000-000000000001`, parentUuid: null, origin: { kind: 'human' }, message: { role: 'user', content: s.prompt }, ...base(1) },
      {
        type: 'assistant',
        uuid: `b000000${n}-0000-4000-8000-000000000002`,
        message: { id: `msg_guide_${n}`, model: 'claude-sonnet-5-5', content: [{ type: 'text', text: s.answer }], usage: { input_tokens: 1200, output_tokens: 300, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
        ...base(40),
      },
      { type: 'ai-title', aiTitle: s.title, sessionId: sid },
    ]
    writeFileSync(join(proj, `${sid}.jsonl`), recs.map((r) => JSON.stringify(r)).join('\n') + '\n')
  })
  return ids
}

/** Для снимка «Статистики»: три недели выдуманных сессий — разные модели, источники и проекты, у каждой своя доля. */
function writeStatsSessions(claude: string): void {
  const titles = LANG === 'ru'
    ? ['Отчёт по продажам за квартал', 'Сверка счетов поставщиков', 'Новый экран личного кабинета', 'Миграция базы клиентов', 'Тесты расчёта скидок', 'Ревью запроса на слияние'] // i18n-ignore выдуманные заголовки для снимка
    : ['Quarterly sales report', 'Supplier invoice reconciliation', 'New customer portal screen', 'Customer database migration', 'Discount calculation tests', 'Merge request review']
  const projects = ['C--guide-sales-report', 'C--guide-billing', 'C--guide-portal']
  const entry = ['cli', 'claude-vscode', 'sdk-ts']
  const models = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5']
  let k = 0
  for (let day = 1; day <= 21; day++) {
    const perDay = ((day * 7) % 3) + (day % 6 === 0 ? 0 : 1)
    for (let s = 0; s < perDay; s++) {
      k++
      const sid = `5a1e6000-0000-4000-8000-${String(k).padStart(12, '0')}`
      const proj = join(claude, 'projects', projects[k % projects.length]!)
      mkdirSync(proj, { recursive: true })
      const t0 = Date.now() - day * 86_400_000 + (9 + ((k * 5) % 9)) * 3_600_000 - 12 * 3_600_000
      const base = (dt: number) => ({ sessionId: sid, cwd: `C:\\Projects\\${projects[k % projects.length]!.slice(9)}`, version: '2.1.290', entrypoint: entry[k % entry.length], timestamp: new Date(t0 + dt * 1000).toISOString(), userType: 'external' })
      const recs: Record<string, unknown>[] = []
      const turns = 2 + (k % 4)
      for (let i = 0; i < turns; i++) {
        const model = models[(k + i) % models.length]!
        const scale = 1 + ((k * 3 + i) % 7)
        recs.push({ type: 'user', uuid: `c0000000-${String(k).padStart(4, '0')}-4000-8000-${String(i * 2 + 1).padStart(12, '0')}`, message: { role: 'user', content: titles[k % titles.length] }, ...base(i * 600 + 1) })
        recs.push({
          type: 'assistant',
          uuid: `c0000000-${String(k).padStart(4, '0')}-4000-8000-${String(i * 2 + 2).padStart(12, '0')}`,
          message: { id: `msg_stats_${k}_${i}`, model, content: [{ type: 'text', text: '…' }], usage: { input_tokens: 800 * scale, output_tokens: 600 * scale, cache_read_input_tokens: 40_000 * scale, cache_creation_input_tokens: 6_000 * scale } },
          ...base(i * 600 + 60),
        })
      }
      recs.push({ type: 'ai-title', aiTitle: titles[k % titles.length], sessionId: sid })
      writeFileSync(join(proj, `${sid}.jsonl`), recs.map((r) => JSON.stringify(r)).join('\n') + '\n')
    }
  }
}

async function until<T>(what: string, fn: () => Promise<T>, ok: (v: T) => boolean, ms = 30_000): Promise<T> {
  const end = Date.now() + ms
  let last: T
  do {
    last = await fn()
    if (ok(last)) return last
    await sleep(250)
  } while (Date.now() < end)
  throw new Error(`guide-shots: не дождались — ${what}`)
}

let win: Page
let app: ElectronApplication
const written: string[] = []

interface Mark {
  at: Locator
  n: number
  /** где кружок: на левом верхнем углу (по умолчанию), снаружи справа или слева, по центру, под элементом */
  pos?: 'tl' | 'r' | 'l' | 'c' | 'b'
  /** обвести элемент рамкой */
  ring?: boolean
}

/** Размер страницы в CSS-пикселях (с подменой метрик — не окна). */
const viewport = () => win.evaluate(() => [innerWidth, innerHeight] as const)

/**
 * Снимок: области `el` (их объединение с отступом) или окно целиком. `marks` — номера в кружках (на них ссылается
 * текст руководства), `rings` — рамки вокруг элементов без номера.
 */
async function shot(name: string, o: { el?: Locator | Locator[]; pad?: number; marks?: Mark[]; rings?: Locator[] } = {}): Promise<void> {
  if (ONLY && !ONLY.includes(name)) return
  await sleep(350)
  const boxOf = async (l: Locator) => {
    const b = await l.boundingBox()
    if (!b) throw new Error(`guide-shots: «${name}» — элемент не на экране`)
    return b
  }
  const overlay: { ring: boolean; x: number; y: number; w: number; h: number; n?: number; pos?: string }[] = []
  for (const r of o.rings ?? []) {
    const b = await boxOf(r)
    overlay.push({ ring: true, x: b.x, y: b.y, w: b.width, h: b.height })
  }
  for (const m of o.marks ?? []) {
    const b = await boxOf(m.at)
    overlay.push({ ring: !!m.ring, x: b.x, y: b.y, w: b.width, h: b.height, n: m.n, pos: m.pos ?? 'tl' })
  }
  if (overlay.length)
    await win.evaluate((items) => {
      const root = document.createElement('div')
      root.id = 'guide-overlay'
      root.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647'
      const R = 11
      for (const it of items) {
        if (it.ring) {
          const d = document.createElement('div')
          d.style.cssText = `position:absolute;left:${it.x + 1}px;top:${it.y + 1}px;width:${it.w - 6}px;height:${it.h - 6}px;border:2px solid #f43f5e;border-radius:5px`
          root.append(d)
        }
        if (it.n === undefined) continue
        const at: Record<string, [number, number]> = {
          tl: [it.x + 4, it.y + 4],
          l: [it.x - R - 4, it.y + it.h / 2],
          r: [it.x + it.w + R + 4, it.y + it.h / 2],
          c: [it.x + it.w / 2, it.y + it.h / 2],
          b: [it.x + it.w / 2, it.y + it.h + R + 2],
        }
        const [cx, cy] = at[it.pos!]!
        const x = Math.min(Math.max(cx, R + 2), innerWidth - R - 2)
        const y = Math.min(Math.max(cy, R + 2), innerHeight - R - 2)
        const d = document.createElement('div')
        d.textContent = String(it.n)
        d.style.cssText = `position:absolute;left:${x - R}px;top:${y - R}px;width:${2 * R}px;height:${2 * R}px;border-radius:50%;background:#f43f5e;color:#fff;font:700 13px/22px "Segoe UI",sans-serif;text-align:center;box-shadow:0 0 0 2px #fff,0 2px 6px rgba(0,0,0,.35)`
        root.append(d)
      }
      document.body.append(root)
    }, overlay)
  const path = join(OUT, `${name}.png`)
  if (o.el) {
    const [vw, vh] = await viewport()
    const list = Array.isArray(o.el) ? o.el : [o.el]
    const boxes = await Promise.all(list.map(boxOf))
    const pad = o.pad ?? 12
    const x0 = Math.max(0, Math.min(...boxes.map((b) => b.x)) - pad)
    const y0 = Math.max(0, Math.min(...boxes.map((b) => b.y)) - pad)
    const x1 = Math.min(vw, Math.max(...boxes.map((b) => b.x + b.width)) + pad)
    const y1 = Math.min(vh, Math.max(...boxes.map((b) => b.y + b.height)) + pad)
    await win.screenshot({ path, clip: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }, animations: 'disabled', caret: 'hide' })
  } else await win.screenshot({ path, animations: 'disabled', caret: 'hide' })
  if (overlay.length) await win.evaluate(() => document.getElementById('guide-overlay')?.remove())
  written.push(name)
  console.log(`  ${name}.png`)
}

/** Размер страницы и масштаб снимков: подмена метрик (как в DevTools), окно Windows не меняется. */
let cdp: Awaited<ReturnType<ReturnType<Page['context']>['newCDPSession']>> | undefined
async function metrics(width: number, height: number): Promise<void> {
  // подмена живёт, пока жив сеанс CDP: он один на весь прогон
  cdp ??= await win.context().newCDPSession(win)
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: SCALE, mobile: false })
  await sleep(400)
}

const invoke = <T = unknown>(channel: string, req: unknown) =>
  win.evaluate(
    async ([c, r]) => {
      const res = await (window as any).efpat.invoke(c, r)
      if (!res.ok) throw new Error(`${c}: ${res.error.message}`)
      return res.value
    },
    [channel, req] as const,
  ) as Promise<T>

const open = (type: string, params: unknown) => win.evaluate(([k, p]) => (window as any).__efpatDebug.open(k, p), [type, params] as const)

/** Подставить события в ленту чата окна (как пришли бы от движка); unread — «ответил, не прочитано». */
async function feed(chatId: string, events: unknown[], unread = false): Promise<void> {
  await win.evaluate(
    ([id, evs, mark]) => {
      const c = (window as any).__efpatDebug.chat(id)
      let ts = Date.now() - (evs as unknown[]).length * 6000
      for (const event of evs as unknown[]) c.builder.apply({ sessionId: id, seq: c.builder.lastSeq + 1, ts: (ts += 6000), event })
      if (mark) {
        const last = c.builder.items[c.builder.items.length - 1]
        if (last?.kind === 'turn') c.unread = last.id
      }
      c.listeners.forEach((l: () => void) => l())
    },
    [chatId, events, unread] as const,
  )
}

/** Содержимое активной вкладки dockview (неактивные тоже в DOM, с теми же классами): помечается атрибутом. */
async function activeTab(): Promise<Locator> {
  await win.evaluate(() => {
    for (const e of document.querySelectorAll('[data-guide-active]')) e.removeAttribute('data-guide-active')
    ;(window as any).__efpatDebug.dock().activePanel?.view.content.element?.setAttribute('data-guide-active', '1')
  })
  return win.locator('[data-guide-active]')
}

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true })
  const gl = await startFakeGitLab({ sshHost: 'gitlab.example.com' })
  const dir = mkdtempSync(join(tmpdir(), 'efpat-guide-'))
  const claude = join(dir, 'claude')
  const data = join(dir, 'data')
  const ws = join(dir, 'sales-report')
  for (const d of [join(claude, 'projects'), data, ws]) mkdirSync(d, { recursive: true })
  assertSafe(claude, data, ws)
  writeWorkspace(ws)
  writeSessions(claude, ws)

  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE' && !k.startsWith('VSCODE_')) env[k] = v
  Object.assign(env, {
    EFPAT_DATA_DIR: data,
    EFPAT_CLAUDE_DIR: claude,
    CLAUDE_CONFIG_DIR: claude,
    EFPAT_NO_THROTTLE: '1',
    EFPAT_NO_OS_NOTICE: '1',
    EFPAT_E2E_FORGE: '1',
  })
  if (LANG === 'en') env.EFPAT_LANG = 'en'
  else delete env.EFPAT_LANG

  try {
    app = await _electron.launch({
      executablePath: ELECTRON,
      args: [join(ROOT, 'packages', 'app'), ws],
      env,
      timeout: 60_000,
    })
    win = await app.firstWindow()
    await win.waitForSelector('.activitybar', { timeout: 60_000 })
    await app.evaluate(({ BrowserWindow }, [w, h]) => {
      const b = BrowserWindow.getAllWindows()[0]!
      b.unmaximize()
      b.setContentSize(w, h)
    }, [W, H] as const)
    await sleep(500)

    // расход за неделю — как будто чаты работали эти дни; затем окно перечитывает его
    // (строкой: tsx оборачивает именованные функции в __name, а в окне её нет)
    await win.evaluate(`(() => {
      const log = {}
      ;[1.84, 0.62, 2.31, 0, 1.12, 0.47, 0.95].forEach((usd, i) => {
        const d = new Date(Date.now() - i * 86400000)
        const key = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')
        if (usd) log[key] = { sub: 0, api: usd }
      })
      localStorage.setItem('efpat.spend.v1', JSON.stringify(log))
    })()`)
    await win.reload()
    await win.waitForSelector('.activitybar', { timeout: 60_000 })
    await metrics(W, H)

    // аккаунт «Claude API» с агентом на ключе (ключ ненастоящий: в модель ничего не уходит)
    const acc = await invoke<{ id: string }>('accounts.add', { provider: 'anthropic-api', label: 'Claude API', agentMode: true })
    await invoke('accounts.setKey', { id: acc.id, key: 'sk-ant-guide-0123456789abcdef' })
    // GitLab — для ревью запросов на слияние
    const conn = await invoke<{ id: string }>('forge.connections.save', { kind: 'gitlab', baseUrl: gl.url, token: FAKE_GITLAB_TOKEN })
    await invoke('settings.update', { chat: { confirmCostUsd: 0.5 } })

    // --- чаты: три вкладки с агентом на ключе ---
    const chat = (chatId: string, title: string) =>
      open('chat', { chatId, provider: 'anthropic-api', accountId: acc.id, surface: 'agent', cwd: ws, model: 'claude-sonnet-5-5', effort: 'high', mode: 'default', title })
    // в карточках инструментов — путь без временной папки (имя учётки и случайные буквы снимку ни к чему)
    const report = `${DISPLAY}${'\\'}report.py`
    await chat('guide-c3', TX.chat3)
    await chat('guide-c2', TX.chat2)
    await chat('guide-c1', TX.chat1)
    await win.locator('.chat .composer-input:visible').first().waitFor({ timeout: 30_000 })
    await sleep(4000)

    await feed('guide-c3', [
      { type: 'user.message', id: 'g3-p1', text: TX.p5 },
      { type: 'turn.started', turnId: 'g3-t1' },
      { type: 'message.started', messageId: 'g3-m1', model: 'claude-sonnet-5-5' },
      { type: 'text.final', messageId: 'g3-m1', index: 0, text: TX.a5 },
      { type: 'turn.completed', turnId: 'g3-t1', stop: 'end_turn', durationMs: 21000, costUsd: 0.07 },
    ], true)
    await feed('guide-c2', [
      { type: 'user.message', id: 'g2-p1', text: TX.p4 },
      { type: 'turn.started', turnId: 'g2-t1' },
      { type: 'message.started', messageId: 'g2-m1', model: 'claude-sonnet-5-5' },
      { type: 'text.final', messageId: 'g2-m1', index: 0, text: TX.a4 },
      { type: 'tool.started', toolUseId: 'g2-u1', name: 'Bash', kind: 'shell' },
      { type: 'tool.input', toolUseId: 'g2-u1', input: { command: 'git push -u origin feature/regions', description: TX.pushDesc }, partial: false },
      {
        type: 'interaction.requested',
        request: {
          kind: 'permission',
          requestId: 'g2-r1',
          toolUseId: 'g2-u1',
          toolName: 'Bash',
          input: { command: 'git push -u origin feature/regions', description: TX.pushDesc },
          canRemember: true,
          remember: [{ text: 'Bash(git push:*)', destination: 'localSettings' }],
        },
      },
      { type: 'session.state', state: 'requires_action' },
    ])
    await feed('guide-c1', [
      { type: 'user.message', id: 'g1-p1', text: TX.p1 },
      { type: 'turn.started', turnId: 'g1-t1' },
      { type: 'message.started', messageId: 'g1-m1', model: 'claude-sonnet-5-5' },
      { type: 'thinking.final', messageId: 'g1-m1', index: 0, text: TX.think1 },
      { type: 'text.final', messageId: 'g1-m1', index: 1, text: TX.a1 },
      { type: 'tool.started', toolUseId: 'g1-u1', name: 'Read', kind: 'read' },
      { type: 'tool.input', toolUseId: 'g1-u1', input: { file_path: report }, partial: false },
      { type: 'tool.result', toolUseId: 'g1-u1', ok: true, text: REPORT_OLD },
      { type: 'message.started', messageId: 'g1-m2', model: 'claude-sonnet-5-5' },
      { type: 'tool.started', toolUseId: 'g1-u2', name: 'Edit', kind: 'edit' },
      {
        type: 'tool.input',
        toolUseId: 'g1-u2',
        input: { file_path: report, old_string: 'def build(rows):\n    total = sum(float(r["amount"]) for r in rows)\n    return {"total": total}\n', new_string: REPORT_NEW_PART },
        partial: false,
      },
      { type: 'tool.result', toolUseId: 'g1-u2', ok: true, text: `The file ${report} has been updated.` },
      { type: 'message.started', messageId: 'g1-m3', model: 'claude-sonnet-5-5' },
      { type: 'text.final', messageId: 'g1-m3', index: 0, text: TX.a2 },
      { type: 'turn.completed', turnId: 'g1-t1', stop: 'end_turn', durationMs: 47000, costUsd: 0.42 },
      { type: 'user.message', id: 'g1-p2', text: TX.p2 },
      { type: 'turn.started', turnId: 'g1-t2' },
      { type: 'message.started', messageId: 'g1-m4', model: 'claude-sonnet-5-5' },
      { type: 'tool.started', toolUseId: 'g1-u3', name: 'Bash', kind: 'shell' },
      { type: 'tool.input', toolUseId: 'g1-u3', input: { command: 'python -m pytest -q', description: TX.bashDesc }, partial: false },
      { type: 'tool.result', toolUseId: 'g1-u3', ok: true, text: '......                                                                   [100%]\n6 passed in 0.41s' },
      { type: 'message.started', messageId: 'g1-m5', model: 'claude-sonnet-5-5' },
      { type: 'text.final', messageId: 'g1-m5', index: 0, text: TX.a3 },
      { type: 'turn.completed', turnId: 'g1-t2', stop: 'end_turn', durationMs: 12000, costUsd: 0.59 },
      { type: 'context.updated', usedTokens: 23800, maxTokens: 200000, percent: 12, model: 'claude-sonnet-5-5' },
      { type: 'session.state', state: 'idle' },
    ])
    // правка агента — на диске, как после настоящего хода (для панели Git)
    writeFileSync(join(ws, 'report.py'), REPORT_OLD.replace('def build(rows):\n    total = sum(float(r["amount"]) for r in rows)\n    return {"total": total}\n', REPORT_NEW_PART))
    // панель «Чаты» видна слева
    await win.locator('.activity-item').nth(1).click()
    await sleep(800)
    const c1 = await activeTab()

    // 1) окно целиком с номерами частей
    await shot('overview', {
      marks: [
        { at: win.locator('.titlebar-left'), n: 1, ring: true, pos: 'r' },
        { at: win.locator('.activitybar'), n: 2, ring: true },
        { at: win.locator('.sidebar-body').first(), n: 3, ring: true },
        { at: win.locator('.dv-groupview.dv-active-group .dv-tabs-and-actions-container').first(), n: 4, ring: true },
        { at: c1.locator('.chat-header'), n: 5, ring: true },
        { at: c1.locator('.chat-feed'), n: 6, ring: true },
        { at: c1.locator('.composer'), n: 7, ring: true },
        { at: win.locator('.statusbar'), n: 8, ring: true, pos: 'c' },
      ],
    })

    // 2) шапка чата: аккаунт, папка, модель, усилие, режим, «Инструкция», Jira
    const head = c1.locator('.chat-header')
    await shot('chat-header', { el: head, pad: 6 })

    // 3) лента: запрос, ход мыслей, правка с диффом, команда, итог хода
    await metrics(W, 1060)
    await c1.locator('.chat-feed').evaluate((el) => el.scrollTo({ top: 0 }))
    await shot('chat-feed', { el: [c1.locator('.chat-feed > *').first(), c1.locator('.chat-feed > *').last()], pad: 14 })
    await metrics(W, H)

    // 4) откат к запросу — кнопка в углу запроса при наведении
    const prompt = c1.locator('.chat-feed > .chat-prompt').first()
    await prompt.hover()
    await sleep(300)
    await shot('chat-rewind', { el: prompt, pad: 10, rings: [prompt.locator('.prompt-actions')] })

    // 5) вкладки и «Открытые чаты»: зелёная точка — ответил, не прочитано; «!» — ждёт разрешения
    await shot('chat-tabs', { el: win.locator('.dv-groupview.dv-active-group .dv-tabs-container').first(), pad: 0 })
    await shot('chats-open', { el: win.locator('.sidebar .chats-open-list').first(), pad: 6 })

    // 6) карточка разрешения во второй вкладке
    await win.locator('.dv-tab', { hasText: TX.chat2 }).first().click()
    await sleep(600)
    await shot('chat-permission', { el: (await activeTab()).locator('.chat-feed .interaction.permission').last(), pad: 10 })
    await win.locator('.dv-tab', { hasText: TX.chat1 }).first().click()
    await sleep(500)

    // 7) «Отправить позже»: меню часов
    const tab1 = await activeTab()
    const input = tab1.locator('.composer-input')
    await input.fill(TX.draft)
    await tab1.locator('.composer-schedule').click()
    const menu = win.locator('.context-menu')
    await menu.waitFor({ timeout: 10_000 })
    await shot('chat-schedule-menu', { el: [menu, tab1.locator('.composer')], pad: 8 })
    await menu.locator('.menu-item').nth(1).click()
    const strip = tab1.locator('.chat-scheduled')
    await strip.waitFor({ timeout: 10_000 })
    await shot('chat-scheduled', { el: [strip, tab1.locator('.composer')], pad: 6 })
    await strip.locator('.link-inline').last().click()
    await input.fill('')

    // 8) вопрос перед дорогим сообщением (порог $0.50 в настройках, чат уже стоил $0.59)
    await input.fill(TX.budgetMsg)
    await input.press('Enter')
    const dlg = win.locator('.dialog')
    await dlg.waitFor({ timeout: 10_000 })
    await shot('chat-budget', { el: dlg, pad: 10 })
    await dlg.locator('.dialog-buttons .btn:not(.primary)').last().click()
    await input.fill('')

    // 9) своя инструкция чата
    await head.locator('.chip-btn', { has: win.locator('.codicon-note') }).click()
    await dlg.waitFor({ timeout: 10_000 })
    await dlg.locator('.dialog-input').fill(TX.instruction)
    await shot('chat-instruction', { el: dlg, pad: 10 })
    await dlg.locator('.btn.primary').click()
    await sleep(800)

    // 10) расход за день в строке состояния
    const spend = win.locator('.statusbar .status-item', { has: win.locator('.codicon-credit-card') })
    await spend.waitFor({ timeout: 10_000 })
    await shot('chat-spend', { el: win.locator('.statusbar'), pad: 0, rings: [spend] })

    // 11) умолчания рабочей области — команда в палитре
    await win.keyboard.press('ControlOrMeta+Shift+P')
    await win.locator('.qi-input').fill(LANG === 'ru' ? '>по умолчанию в рабочей' : '>default in this workspace')
    await sleep(500)
    await shot('chat-defaults', { el: win.locator('.quick-input'), pad: 6 })
    await win.keyboard.press('Escape')

    // 13) чат в отдельной ветке: кнопка в панели «Чаты» → имя ветки → новая вкладка в папке рядом с репозиторием
    await win.locator('.dv-tab', { hasText: TX.chat1 }).first().click()
    await win.locator('.chats-actions .btn', { has: win.locator('.codicon-git-branch') }).click()
    await dlg.waitFor({ timeout: 10_000 })
    await dlg.locator('.dialog-input').fill('claude/regions-chart')
    await shot('chat-worktree-dialog', { el: dlg, pad: 10 })
    await dlg.locator('.btn.primary').click()
    await win.locator('.dv-tab', { hasText: 'claude/regions-chart' }).first().waitFor({ timeout: 30_000 })
    await sleep(1500)
    for (const x of await win.locator('.toast .icon-btn').all()) await x.click().catch(() => undefined)
    // (снимок — список: у временной папки снимков чат ещё и предупреждает о недоверенной папке, у вас этого не будет)
    await shot('chat-worktree', { el: win.locator('.sidebar .chats-open-list').first(), pad: 6, rings: [win.locator('.sidebar .chats-open-list .list-row', { hasText: 'claude/regions-chart' })] })

    // 14) история: поиск и транскрипт
    await until('индекс истории', () => win.evaluate(() => (window as any).__efpatDebug.historyCall('status')), (s: any) => s.msgs > 0, 60_000)
    await win.keyboard.press('ControlOrMeta+Shift+F')
    const q = win.locator('.search-input')
    await q.fill(TX.query)
    await q.press('Enter')
    await win.locator('.result-hit').first().waitFor({ timeout: 30_000 })
    await sleep(500)
    await shot('history-search', { el: await activeTab(), pad: 0 })

    // 14б) «Статистика»: три недели выдуманных сессий (модели, источники, проекты), вкладка — щелчком по строке лимитов
    if (!ONLY || ONLY.includes('stats')) {
      writeStatsSessions(claude)
      await until('сессии статистики в индексе', () => win.evaluate(() => (window as any).__efpatDebug.historyCall('sessions.list', { limit: 200 })), (r: any) => (r?.sessions ?? []).length >= 30, 60_000)
      await open('stats', {})
      const st = win.locator('.stats-editor')
      await st.locator('.st-kpi-value').first().waitFor({ timeout: 30_000 })
      await sleep(800)
      await shot('stats', { el: [st.locator('.stats-head'), st.locator('.st-card').first()], pad: 8 })
    }

    // 15) превью HTML: «Выбрать элемент» — наведение подсвечивает таблицу
    await open('file', { path: join(ws, 'report.html'), mode: 'preview' })
    await win.locator('.html-pick-btn').click()
    const frame = win.frameLocator('iframe.html-preview')
    await frame.locator('table').hover()
    await sleep(500)
    await shot('html-pick', { el: [frame.locator('h1'), frame.locator('table'), win.locator('.html-pick-btn')], pad: 24, rings: [win.locator('.html-pick-btn')] })
    await win.keyboard.press('Escape')

    // 15б) «Спросить ИИ о выделенном»: строки спецификации выделены, Ctrl+I — меню запросов. Файл — вне репозитория,
    // чтобы не попасть в панель Git на следующих снимках
    {
      const spec = join(dir, 'specs', TX.specName)
      mkdirSync(join(dir, 'specs'), { recursive: true })
      writeFileSync(spec, TX.spec + '\n')
      await open('file', { path: spec, mode: 'source' })
      const tab = await activeTab()
      const lines = tab.locator('.code-view .view-lines')
      await lines.waitFor({ timeout: 30_000 })
      await lines.click()
      await win.keyboard.press(DOC_START)
      for (let i = 0; i < 4; i++) await win.keyboard.press('ArrowDown')
      for (let i = 0; i < 4; i++) await win.keyboard.press('Shift+ArrowDown')
      await tab.locator('.ask-ai-btn').waitFor({ state: 'visible', timeout: 10_000 })
      await win.keyboard.press('ControlOrMeta+i')
      await win.locator('.quick-input .qi-row').nth(5).waitFor({ timeout: 10_000 })
      await sleep(300)
      await shot('selection-ai', { el: [win.locator('.quick-input'), tab.locator('.selected-text').last()], pad: 16 })
      await win.keyboard.press('Escape')
      await win.evaluate(() => (window as any).__efpatDebug.dock().activePanel?.api.close())
    }

    // 15в) редактор запросов: свой раздел наверху со своим запросом по маске, «Перевести» убран из меню, «Мои» удалён;
    // после снимка — исходное меню
    {
      const ref = (id: string) => ({ id, ref: id })
      await invoke('settings.update', {
        prompts: {
          items: [],
          builtin: [],
          sections: [
            { id: 'fs', title: TX.sectionTitle, items: [{ id: 'fs1', title: TX.promptTitle, text: TX.promptText, edits: false, files: '*.md' }] },
            { id: 'general', key: 'general', items: ['explain', 'improve', 'shorten'].map(ref) },
            { id: 'spec', key: 'spec', items: ['review', 'questions', 'acceptance', 'tests', 'story', 'mermaid', 'fields', 'consistency'].map(ref) },
          ],
        },
      })
      await open('selection-prompts', {})
      const tab = await activeTab()
      await tab.locator('.pe-item', { hasText: TX.promptTitle }).click()
      await tab.locator('.pe-text').waitFor({ timeout: 15_000 })
      await sleep(300)
      await shot('selection-prompts', { el: tab, pad: 0 })
      await win.evaluate(() => (window as any).__efpatDebug.dock().activePanel?.api.close())
      await invoke('settings.update', { prompts: { items: [], builtin: [], sections: null } })
    }

    // 15г) кнопки поля ввода: Handoff, Compact и своя «Дальше» (запрос через окно) с открытой сеткой значков
    {
      await invoke('settings.update', {
        quickButtons: {
          items: [
            { id: 'handoff', label: 'Handoff', icon: 'hand', action: 'command', command: 'handoff', mode: 'ask' },
            { id: 'compact', label: 'Compact', icon: 'pie', action: 'command', command: 'compact', mode: 'ask' },
            { id: 'b1', label: TX.qbLabel, icon: 'rocket', action: 'prompt', text: TX.qbText, mode: 'ask' },
          ],
        },
      })
      await open('quick-buttons', {})
      const tab = await activeTab()
      const card = tab.locator('.qb-card').nth(2)
      await card.locator('.qb-icon-pick').click()
      await card.locator('.qb-icons').waitFor({ timeout: 15_000 })
      await card.evaluate((el) => {
        const box = el.closest('.scroll-y')!
        box.scrollTo({ top: box.scrollTop + el.getBoundingClientRect().top - box.getBoundingClientRect().top - 16 })
      })
      await sleep(300)
      await shot('quick-buttons', { el: card, pad: 10 })
      await win.evaluate(() => (window as any).__efpatDebug.dock().activePanel?.api.close())
      await invoke('settings.update', { quickButtons: { items: null } })
    }

    // 16) Git: изменения агента, сообщение коммита
    await win.locator('.activity-item[title*="Git"]').first().click()
    await win.locator('.git-message').waitFor({ timeout: 30_000 })
    await until('правка в панели Git', () => win.evaluate(() => (window as any).__efpatDebug.git.getState().repos.map((r: any) => r.status?.changes?.length ?? 0)), (n: number[]) => n.some((x) => x > 0))
    await win.locator('.git-message').fill(TX.commitMsg)
    await shot('git-panel', { el: win.locator('.sidebar').first(), pad: 0 })

    // 17) запрос на слияние: замечания галочками → «В чат…»
    await open('forge-mr', { conn: conn.id, project: FAKE_GITLAB.project, number: 3, title: 'Add export button' })
    await sleep(500)
    const mr = await activeTab()
    await mr.locator('.forge-note', { hasText: 'Rename this?' }).waitFor({ timeout: 15_000 })
    await mr.locator('.forge-note', { hasText: 'Rename this?' }).locator('.forge-note-pick').check()
    await mr.locator('.forge-note', { hasText: 'Looks good' }).locator('.forge-note-pick').check()
    await metrics(W, 1000)
    await shot('forge-review', { el: await activeTab(), pad: 0, rings: [mr.locator('.forge-pickbar')] })
    await metrics(W, H)

    // 18) комментарий к строке диффа
    await mr.locator('.ui-tab').nth(1).click()
    await mr.locator('.forge-file-head', { hasText: 'app.ts' }).click()
    const line = mr.locator('.diff-line.add', { hasText: 'export const b = 3' })
    await line.waitFor({ timeout: 15_000 })
    await line.hover()
    await sleep(300)
    await shot('forge-line', { el: [mr.locator('.forge-file-head', { hasText: 'app.ts' }), line], pad: 40, rings: [line.locator('.diff-comment')] })
    await line.locator('.diff-comment').click()
    await win.locator('.dialog .dialog-input').fill(TX.lineComment)
    await shot('forge-line-dialog', { el: win.locator('.dialog'), pad: 10 })
    await win.locator('.dialog .dialog-buttons .btn:not(.primary)').last().click()

    // 19) настройки чата: пороги вопроса, умолчания рабочей области
    await open('settings', {})
    const h2 = win.locator('.settings-inner h2', { hasText: LANG === 'ru' ? /^Чат$/ : /^Chat$/ })
    await h2.waitFor({ timeout: 15_000 })
    // разделы открываются свёрнутыми: раскрыть «Чат»
    await h2.locator('.settings-section-head').click()
    await win.locator('#settings-chat .settings-section-body').waitFor({ timeout: 15_000 })
    // мышь — с заголовка: подсветка наведения не нужна на снимке
    await win.mouse.move(0, 0)
    await metrics(W, 1000)
    await h2.evaluate((el) => {
      const box = el.closest('.scroll-y')!
      box.scrollTo({ top: box.scrollTop + el.getBoundingClientRect().top - box.getBoundingClientRect().top - 16 })
    })
    await sleep(400)
    const modules = win.locator('.settings-inner h2', { hasText: LANG === 'ru' ? /^Модули$/ : /^Modules$/ })
    await shot('settings-chat', { el: [win.locator('#settings-chat'), modules], pad: 4 })
    await metrics(W, H)

    // 20) «Аккаунты»: ключ Claude API, на нём — агент
    await open('accounts', {})
    const accCard = win.locator('.acc-card', { hasText: 'Claude API' }).first()
    await accCard.waitFor({ timeout: 15_000 })
    await shot('accounts-key', { el: accCard, pad: 10 })

    console.log(`Готово: ${written.length} снимков → ${OUT}`)
  } finally {
    if (KEEP) {
      console.log(`Окно оставлено открытым (--keep). Папка: ${dir}`)
      return
    }
    await app?.close().catch(() => undefined)
    await gl.close()
    assertSafe(dir)
    removeTmp(dir)
  }
}

await main()

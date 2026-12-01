import { test } from 'node:test'
import assert from 'node:assert/strict'
import fsp from 'node:fs/promises'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDangerousPath } from '@efpat/shared/dangerousPath'
import { AgentPanelService, EvidenceResolver, SessionScanner, claudeDirs, isPlanPathAllowed, parsePlan, resolvePlan } from './index'

// F8: пути из журнала (вход tool_use, cwd) могут вести на \\хост\share — панель не должна их ни читать, ни stat'ить.
// Обращения к сети ловит подмена fs/promises: сетевой путь до настоящего fs не доходит, а попадает в список.

const B = '\\'
// сетевой корень: UNC в Windows, autofs /net в macOS (UNC там — обычный относительный путь, до сети не доходит)
const EVIL = process.platform === 'win32' ? B + B + 'evil.invalid' + B + 'share' : '/net/evil.invalid/share'

const line = (o: unknown) => JSON.stringify(o) + '\n'
const ts = (ms: number) => new Date(ms).toISOString()

function spyFs() {
  const seen: string[] = []
  const target = fsp as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>
  const names = ['stat', 'lstat', 'readdir', 'readFile', 'open', 'realpath'] as const
  const orig = Object.fromEntries(names.map((n) => [n, target[n]!]))
  for (const n of names) {
    const real = orig[n]!
    target[n] = (p: unknown, ...rest: unknown[]) => {
      if (typeof p === 'string' && isDangerousPath(p)) {
        seen.push(p)
        return Promise.reject(Object.assign(new Error('сеть в тесте'), { code: 'ENOENT' }))
      }
      return real(p, ...rest)
    }
  }
  syncBuiltinESMExports()
  return {
    seen,
    restore() {
      Object.assign(target, orig)
      syncBuiltinESMExports()
    },
  }
}

test('план: только из папок планов, сетевой и посторонний путь из tool_use не перебивают настоящий', async () => {
  const root = mkdtempSync(join(tmpdir(), 'efpat-ak-unc-'))
  try {
    const plans = join(root, 'plans')
    const good = join(plans, 'calm-plan.md')
    assert.ok(isPlanPathAllowed(good, [plans]))
    assert.ok(!isPlanPathAllowed(EVIL + '\\p.md', [plans]))
    assert.ok(!isPlanPathAllowed(join(root, 'elsewhere.md'), [plans]))
    assert.ok(!isPlanPathAllowed(join(plans, '..', 'settings.json'), [plans]))
    assert.ok(!isPlanPathAllowed('\\\\?\\' + good, [plans]), 'путь устройства к той же папке — нет')

    const t0 = Date.now() - 100_000
    const file = join(root, 's.jsonl')
    writeFileSync(
      file,
      [
        { type: 'attachment', timestamp: ts(t0), attachment: { type: 'plan_file_reference', planFilePath: good } },
        { type: 'assistant', timestamp: ts(t0 + 1000), message: { content: [{ type: 'tool_use', id: 'a', name: 'ExitPlanMode', input: { planFilePath: EVIL + '\\p.md' } }] } },
        { type: 'attachment', timestamp: ts(t0 + 2000), attachment: { type: 'plan_mode', planFilePath: '//evil.invalid/share/p.md' } },
        { type: 'assistant', timestamp: ts(t0 + 3000), message: { content: [{ type: 'tool_use', id: 'b', name: 'X', input: { planFilePath: join(root, 'elsewhere.md') } }] } },
      ]
        .map(line)
        .join(''),
    )
    const strict = await new SessionScanner({ planDirs: [plans] }).scan(file)
    assert.equal(strict.planFilePath, good)
    assert.equal(strict.planAt, t0, 'чужой путь не двигает фазу')
    // без папок планов (сверка с расширением) — хотя бы не сетевой
    const loose = await new SessionScanner().scan(file)
    assert.equal(loose.planFilePath, join(root, 'elsewhere.md'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('улики: сетевые корни из журнала не stat\'ятся, сетевая папка рабочей области — да', async () => {
  const local = mkdtempSync(join(tmpdir(), 'efpat-ak-unc-'))
  const spy = spyFs()
  try {
    mkdirSync(join(local, 'src'))
    writeFileSync(join(local, 'src', 'a.ts'), 'x')
    const plan = parsePlan('C:/plans/p.md', 0, '# П\n\n- поправить `src/a.ts` и папку `src/sub/`', true, 50)
    await resolvePlan(plan, new EvidenceResolver([EVIL, local], new Set(), new Set(), 0))
    assert.equal(spy.seen.length, 0, 'сетевой корень из журнала: ' + spy.seen.join(', '))
    // пользователь сам открыл сетевую папку рабочей областью — внутри неё проверяем
    await resolvePlan(plan, new EvidenceResolver([EVIL], new Set(), new Set(), 0, undefined, [EVIL]))
    assert.ok(spy.seen.length > 0 && spy.seen.every((p) => p.toLowerCase().startsWith(EVIL)), spy.seen.join(', '))
  } finally {
    spy.restore()
    rmSync(local, { recursive: true, force: true })
  }
})

test('панель: подложенные сетевые пути (план, cwd, правленые файлы, журнал от окна) до fs не доходят', async () => {
  const root = mkdtempSync(join(tmpdir(), 'efpat-ak-unc-'))
  const spy = spyFs()
  try {
    const now = Date.now()
    const dirs = claudeDirs(root)
    const proj = join(dirs.projects, 'C--work-proj')
    mkdirSync(proj, { recursive: true })
    mkdirSync(dirs.plans, { recursive: true })
    const planPath = join(dirs.plans, 'calm-plan.md')
    writeFileSync(planPath, '# Настоящий план\n\n- поправить `src/a.ts`\n- папка `src/sub/`\n')
    const sid = '11111111-2222-3333-4444-666666666666'
    const file = join(proj, sid + '.jsonl')
    writeFileSync(
      file,
      [
        { type: 'attachment', timestamp: ts(now - 60_000), attachment: { type: 'plan_file_reference', planFilePath: planPath } },
        { type: 'assistant', cwd: EVIL + '\\proj', timestamp: ts(now - 50_000), message: { content: [{ type: 'tool_use', id: 'e', name: 'Edit', input: { file_path: EVIL + '\\proj\\lib\\b.ts' } }] } },
        { type: 'assistant', timestamp: ts(now - 40_000), message: { content: [{ type: 'tool_use', id: 'p', name: 'ExitPlanMode', input: { planFilePath: EVIL + '\\x.md' } }] } },
      ]
        .map(line)
        .join(''),
    )
    const svc = new AgentPanelService({ claudeDir: root, overrides: () => new Map() })
    const p = await svc.panel({ sessionId: sid, folders: [] })
    assert.equal(p.plan?.title, 'Настоящий план')
    assert.equal(p.cwd, EVIL + '\\proj', 'cwd показывается, но корнем улик не становится')
    // журнал от окна по сетевому пути не читается — ищется свой по id
    const q = await svc.panel({ sessionId: sid, file: EVIL + '\\' + sid + '.jsonl', folders: [] })
    assert.equal(q.file, file)
    assert.equal(spy.seen.length, 0, spy.seen.join(', '))
  } finally {
    spy.restore()
    rmSync(root, { recursive: true, force: true })
  }
})

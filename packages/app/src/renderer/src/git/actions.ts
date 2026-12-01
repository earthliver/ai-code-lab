import type { GitFileChange, GitStatus } from '@efpat/shared/git'
import { lang, t, tp } from '@efpat/shared/i18n'
import { invoke, type IpcError } from '../ipc'
import { openEditor } from '../editors/registry'
import type { DiffParams } from '../editors/file/DiffEditor'
import { engineCall } from '../engine/client'
import { notify } from '../state/notify'
import { confirm, askText } from '../workbench/Dialogs'
import { useQuickInput, type QuickItem } from '../workbench/quickStore'
import { repoInfo, useGit } from './store'
import { oneShotAccountId } from '../accounts/chat'

export type ChangeGroup = 'merge' | 'staged' | 'changes' | 'untracked'

const name = (p: string) => p.split('/').pop() ?? p

/** Изменение файла во вкладке диффа: индекс ↔ HEAD у проиндексированного, рабочая копия ↔ индекс у прочих. */
export function openChange(root: string, c: GitFileChange, group: ChangeGroup, opts: { preview?: boolean; side?: boolean } = { preview: true }): void {
  if (group === 'untracked' || group === 'merge') {
    openEditor('file', { path: c.abs }, opts)
    return
  }
  const p: DiffParams =
    group === 'staged'
      ? { kind: 'git', root, path: c.path, origPath: c.orig, left: 'HEAD', right: 'INDEX', title: t('{name} (индекс)', { name: name(c.path) }) }
      : { kind: 'git', root, path: c.path, left: 'INDEX', right: 'WORKTREE', title: t('{name} (рабочая копия)', { name: name(c.path) }) }
  openEditor('diff', p, opts)
}

/** Файл коммита против родителя. */
export function openCommitChange(root: string, hash: string, c: GitFileChange): void {
  openEditor('diff', {
    kind: 'git',
    root,
    path: c.path,
    origPath: c.orig,
    left: `${hash}^`,
    right: hash,
    title: `${name(c.path)} (${hash.slice(0, 7)})`,
  } satisfies DiffParams, { preview: true })
}

async function guarded(what: string, fn: () => Promise<unknown>): Promise<boolean> {
  try {
    await fn()
    return true
  } catch (e) {
    notify('error', `${what}: ${(e as Error).message}`)
    return false
  }
}

export const stage = (root: string, paths: string[]) => guarded(t('Не удалось проиндексировать'), () => invoke('git.stage', { root, paths }))
export const unstage = (root: string, paths: string[]) => guarded(t('Не удалось убрать из индекса'), () => invoke('git.unstage', { root, paths }))

/** Отмена правок необратима — всегда с подтверждением; неотслеживаемые уходят в Корзину. */
export async function discard(root: string, tracked: GitFileChange[], untracked: GitFileChange[]): Promise<void> {
  const total = tracked.length + untracked.length
  if (!total) return
  const one = total === 1 ? (tracked[0] ?? untracked[0])! : null
  const r = await confirm(
    t('Отменить изменения'),
    one ? t('Отменить изменения в «{path}»?', { path: one.path }) : t('Отменить изменения в {n} файлах?', { n: total }),
    [
      { id: 'discard', label: t('Отменить изменения'), primary: true },
      { id: 'cancel', label: t('Отмена') },
    ],
    'cancel',
    [tracked.length ? t('Правки отслеживаемых файлов будут потеряны безвозвратно.') : '', untracked.length ? t('Новые файлы уйдут в Корзину.') : '']
      .filter(Boolean)
      .join(' '),
  )
  if (r !== 'discard') return
  await guarded(t('Не удалось отменить изменения'), () =>
    invoke('git.discard', { root, paths: tracked.map((c) => c.path), untracked: untracked.map((c) => c.path) }),
  )
}

/**
 * Коммит черновика. Если в индексе пусто, а изменения есть — предложить проиндексировать всё
 * (как «умный коммит» VS Code). Возвращает true, если коммит сделан.
 */
export async function commit(root: string, o: { amend?: boolean; signoff?: boolean } = {}): Promise<boolean> {
  const st = repoInfo(root)?.status
  const message = (useGit.getState().drafts[root.toLowerCase()] ?? '').trim()
  if (!message && !o.amend && !st?.state) {
    notify('warning', t('Введите сообщение коммита'))
    return false
  }
  if (st && !st.staged.length && !o.amend) {
    if (st.merge.length) {
      notify('warning', t('Есть неразрешённые конфликты — сначала разрешите их и проиндексируйте файлы'))
      return false
    }
    const all = [...st.changes, ...st.untracked]
    if (!all.length) {
      notify('info', t('Нет изменений для коммита'))
      return false
    }
    const r = await confirm(
      t('В индексе пусто'),
      t('Проиндексировать все изменения ({n}) и закоммитить?', { n: all.length }),
      [
        { id: 'all', label: t('Да, всё'), primary: true },
        { id: 'cancel', label: t('Отмена') },
      ],
      'cancel',
    )
    if (r !== 'all') return false
    if (!(await stage(root, all.map((c) => c.path)))) return false
  }
  let hash = ''
  const ok = await guarded(t('Коммит не удался'), async () => {
    hash = (await invoke('git.commit', { root, message, amend: o.amend, signoff: o.signoff })).hash
  })
  if (ok) {
    useGit.getState().setDraft(root, '')
    const vars = { hash: hash.slice(0, 7), subject: message.split('\n')[0] || t('(прежнее сообщение)') }
    notify('info', o.amend ? t('Коммит изменён: {hash} — {subject}', vars) : t('Коммит сделан: {hash} — {subject}', vars))
  }
  return ok
}

/** Промпт ✨ — на языке интерфейса: на нём же модель пишет сообщение коммита. */
interface AiPrompt {
  system: string
  /** заголовки частей запроса */
  recent: string
  stat: string
  diff: string
  truncated: string
}

const AI_PROMPT_RU: AiPrompt = {
  system: [
    'Ты пишешь сообщения коммитов git по проиндексированному диффу.', // i18n-ignore
    'Пиши по-русски. Первая строка — суть изменения, до 72 знаков, без точки в конце, без префиксов вида feat:/fix:.', // i18n-ignore
    'Если изменение не тривиальное — пустая строка и 2–6 пунктов «- …» о том, что и зачем поменялось.', // i18n-ignore
    'Не выдумывай того, чего нет в диффе. Без markdown-заголовков, без кавычек вокруг ответа, без подписей и Co-Authored-By.', // i18n-ignore
    'Ответь только текстом сообщения.', // i18n-ignore
  ].join('\n'),
  recent: 'Последние сообщения в этом репозитории (для стиля):', // i18n-ignore
  stat: 'Сводка изменений:', // i18n-ignore
  diff: 'Дифф', // i18n-ignore
  truncated: ' (обрезан)', // i18n-ignore
}

const AI_PROMPT_EN: AiPrompt = {
  system: [
    'You write git commit messages from the staged diff.',
    'Write in English. First line — the gist of the change, up to 72 characters, no trailing period, no prefixes like feat:/fix:.',
    'If the change is not trivial — a blank line and 2–6 bullet points "- …" about what changed and why.',
    'Do not make up anything that is not in the diff. No markdown headings, no quotes around the answer, no signatures and no Co-Authored-By.',
    'Reply with the message text only.',
  ].join('\n'),
  recent: 'Recent messages in this repository (for style):',
  stat: 'Summary of changes:',
  diff: 'Diff',
  truncated: ' (truncated)',
}

/** ✨ Сообщение коммита от ИИ: разовый запрос без инструментов и без записи сессии. */
export async function generateMessage(root: string): Promise<string | null> {
  try {
    const sd = await invoke('git.stagedDiff', { root })
    if (!sd.diff.trim()) {
      notify('warning', t('В индексе пусто — проиндексируйте изменения, по которым писать сообщение'))
      return null
    }
    const recent = await invoke('git.log', { root, max: 8 })
    const p = lang() === 'en' ? AI_PROMPT_EN : AI_PROMPT_RU
    const prompt = [
      recent.commits.length ? `${p.recent}\n${recent.commits.map((c) => `- ${c.subject}`).join('\n')}` : '',
      `${p.stat}\n${sd.stat}`,
      `${p.diff}${sd.truncated ? p.truncated : ''}:\n${sd.diff}`,
    ]
      .filter(Boolean)
      .join('\n\n')
    // в сборке для коллег — по ключу Claude API (accountId), в личной — под входом Claude Code
    const text = await engineCall<string>('oneshot.text', { prompt, system: p.system, cwd: root, model: 'sonnet', effort: 'low', accountId: oneShotAccountId() })
    return text.replace(/^```\w*\n?|\n?```$/g, '').trim() || null
  } catch (e) {
    notify('error', `${t('Сообщение от ИИ')}: ${(e as Error).message}`)
    return null
  }
}

const OP_TEXT = { fetch: t('Получить (fetch)'), pull: t('Получить и слить (pull)'), push: t('Отправить (push)') } as const

/** fetch / pull / push — всегда с подтверждением и счётчиками; ход виден в панели, отмена — там же. */
export async function sync(root: string, op: 'fetch' | 'pull' | 'push'): Promise<void> {
  const st: GitStatus | null | undefined = repoInfo(root)?.status
  const where = st?.upstream ?? t('удалённый репозиторий')
  const branch = st?.head ?? '?'
  const counts = st ? t('Впереди на {ahead}, позади на {behind} (по последним известным данным).', { ahead: st.ahead, behind: st.behind }) : ''
  const msg =
    op === 'push'
      ? st?.upstream
        ? tp(st.ahead, 'Отправить {n} коммит из «{branch}» в {where}?|Отправить {n} коммита из «{branch}» в {where}?|Отправить {n} коммитов из «{branch}» в {where}?', { branch, where })
        : t('Отправить ветку «{branch}» и связать её с удалённой?', { branch })
      : op === 'pull'
        ? t('Получить изменения из {where} и слить с «{branch}»?', { where, branch })
        : t('Получить изменения всех удалённых репозиториев?')
  const r = await confirm(OP_TEXT[op], msg, [
    { id: 'go', label: OP_TEXT[op], primary: true },
    { id: 'cancel', label: t('Отмена') },
  ], 'cancel', counts)
  if (r !== 'go') return
  const opId = crypto.randomUUID()
  try {
    await invoke('git.sync', { root, op, opId })
    notify('info', t('{op}: готово', { op: OP_TEXT[op] }))
  } catch (e) {
    // отмена — не ошибка: по коду GitError (CANCELLED), а не по тексту — текст переводится
    if ((e as IpcError).code !== 'CANCELLED') notify('error', `${OP_TEXT[op]}: ${(e as Error).message}`)
  }
}

export function cancelSync(opId: string): void {
  void invoke('git.cancel', { opId })
}

/** Выбор ветки: переключить, создать новую, взять удалённую. */
export async function pickBranch(root: string): Promise<void> {
  let branches
  try {
    branches = await invoke('git.branches', { root })
  } catch (e) {
    notify('error', (e as Error).message)
    return
  }
  const run = (what: string, fn: () => Promise<unknown>) => () => void guarded(what, fn)
  const local = branches.filter((b) => !b.remote)
  const localNames = new Set(local.map((b) => b.name))
  const items: QuickItem[] = [
    {
      id: '+new',
      label: t('Создать ветку…'),
      icon: 'add',
      run: () =>
        void askText(t('Новая ветка'), t('Имя ветки (от текущего коммита)'), '', 'feature/…').then((n) => {
          if (n?.trim()) void guarded(t('Не удалось создать ветку'), () => invoke('git.checkout', { root, branch: n.trim(), create: true }))
        }),
    },
    ...local.map((b) => ({
      id: 'l:' + b.name,
      label: b.name,
      icon: b.current ? 'check' : 'git-branch',
      description: [b.short, b.track].filter(Boolean).join(' '),
      group: t('Локальные ветки'),
      run: b.current ? () => undefined : run(t('Не удалось переключить ветку'), () => invoke('git.checkout', { root, branch: b.name })),
    })),
    ...branches
      .filter((b) => b.remote)
      .map((b) => {
        const short = b.name.split('/').slice(1).join('/')
        const exists = localNames.has(short)
        return {
          id: 'r:' + b.name,
          label: b.name,
          icon: 'cloud',
          description: exists ? t('есть локальная «{name}»', { name: short }) : b.short,
          group: t('Удалённые ветки'),
          run: exists
            ? run(t('Не удалось переключить ветку'), () => invoke('git.checkout', { root, branch: short }))
            : run(t('Не удалось взять удалённую ветку'), () => invoke('git.checkout', { root, branch: b.name, track: true })),
        }
      }),
  ]
  useQuickInput.getState().showPick({ placeholder: t('Ветка: переключить, создать или взять удалённую'), items, activeId: local.find((b) => b.current) ? 'l:' + local.find((b) => b.current)!.name : undefined })
}

export function openHistory(root: string, path?: string): void {
  openEditor('git-log', { root, path })
}

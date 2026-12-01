import type { GitRepoInfo } from '@efpat/shared/git'
import { t } from '@efpat/shared/i18n'
import { claudeChatTarget } from '../accounts/chat'
import type { ChatParams } from '../editors/chat/ChatEditor'
import { openEditor } from '../editors/registry'
import { useGit } from '../git/store'
import { invoke } from '../ipc'
import { useApp } from '../state/app'
import { notify } from '../state/notify'
import { confirm, askText } from '../workbench/Dialogs'
import { useQuickInput } from '../workbench/quickStore'

/** Рабочее дерево чата: репозиторий, папка дерева и его ветка. */
export interface ChatWorktree {
  root: string
  path: string
  branch: string
}

const pad = (n: number) => String(n).padStart(2, '0')
function stamp(): string {
  const d = new Date()
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`
}

function pickRepo(repos: GitRepoInfo[]): Promise<GitRepoInfo> {
  return new Promise((resolve) =>
    useQuickInput.getState().showPick({
      placeholder: t('В каком репозитории начать отдельную ветку?'),
      items: repos.map((r) => ({ id: r.root, label: r.name, description: r.status?.head ?? '', detail: r.root, icon: 'repo', run: () => resolve(r) })),
    }),
  )
}

/**
 * «Новый чат в отдельной ветке»: ветка от HEAD и рабочее дерево `<репо>.worktrees\<ветка>` рядом с репозиторием —
 * агент правит там, основная папка не трогается. В панели Git дерева нет (оно вне рабочей области): коммиты делает
 * агент или терминал в этой папке.
 */
export async function newChatInWorktree(): Promise<void> {
  const repos = useGit.getState().repos.filter((r) => r.status && !r.unsafe)
  if (!repos.length) return void notify('warning', t('В рабочей области нет репозиториев Git'))
  const repo = repos.length === 1 ? repos[0]! : await pickRepo(repos)
  const branch = await askText(
    t('Чат в отдельной ветке'),
    t('Новая ветка от {head} в {repo}. Агент будет работать в отдельной папке рядом с репозиторием — основную папку он не тронет.', { head: repo.status?.head ?? 'HEAD', repo: repo.name }),
    `claude/${stamp()}`,
    'claude/…',
  )
  if (!branch?.trim()) return
  const target = claudeChatTarget()
  if (!target) return
  try {
    const r = await invoke('git.worktreeAdd', { root: repo.root, branch: branch.trim() })
    const s = useApp.getState().settings?.chat
    openEditor('chat', {
      chatId: crypto.randomUUID(),
      ...target,
      cwd: r.path,
      effort: s?.effort,
      mode: s?.mode,
      title: r.branch,
      worktree: { root: repo.root, path: r.path, branch: r.branch },
    } satisfies ChatParams)
    notify('info', t('Ветка {branch}, папка {path}. В панели Git её нет: коммиты делает агент или терминал в этой папке.', { branch: r.branch, path: r.path }))
  } catch (e) {
    notify('error', (e as Error).message)
  }
}

/**
 * Чат в рабочем дереве закрыли — спросить, что делать с папкой. Процесс агента держит папку ещё секунды после
 * закрытия: удаление — с паузой и одним повтором.
 */
export async function askWorktreeCleanup(w: ChatWorktree): Promise<void> {
  const choice = await confirm(
    t('Рабочее дерево чата'),
    t('Чат работал в ветке {branch}, папка {path}. Что с ней сделать?', { branch: w.branch, path: w.path }),
    [
      { id: 'keep', label: t('Оставить'), primary: true },
      { id: 'folder', label: t('Удалить папку, ветку оставить') },
      { id: 'both', label: t('Удалить папку и ветку') },
    ],
    'keep',
    t('Удаление не тронет несохранённые правки: если они есть, git откажет. Ветка удаляется, только если она уже слита.'),
  )
  if (choice === 'keep') return
  const req = { root: w.root, path: w.path, ...(choice === 'both' ? { deleteBranch: w.branch } : {}) }
  const attempt = () => invoke('git.worktreeRemove', req)
  await new Promise((r) => setTimeout(r, 1500))
  try {
    const r = await attempt().catch(async () => {
      await new Promise((res) => setTimeout(res, 3000))
      return attempt()
    })
    if (r.branchError) notify('warning', t('Папка удалена, ветка {branch} — нет: {why}', { branch: w.branch, why: r.branchError }))
    else notify('info', r.branchDeleted ? t('Папка и ветка {branch} удалены', { branch: w.branch }) : t('Папка удалена, ветка {branch} осталась', { branch: w.branch }))
  } catch (e) {
    notify('error', t('Рабочее дерево не удалено: {why}', { why: (e as Error).message }))
  }
}

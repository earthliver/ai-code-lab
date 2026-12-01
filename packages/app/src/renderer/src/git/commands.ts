import type { GitRepoInfo } from '@efpat/shared/git'
import { t } from '@efpat/shared/i18n'
import { registerCommands } from '../commands/registry'
import { activeFilePath } from '../commands/files'
import { getDockApi } from '../editors/registry'
import { onAgentEvent } from '../engine/client'
import { getChat } from '../chat/store'
import { useLayout } from '../state/layout'
import { useStatus } from '../state/status'
import { notify } from '../state/notify'
import { openChange, openHistory, pickBranch, stage, sync, generateMessage } from './actions'
import { changeCount, repoOfPath, useGit } from './store'
import { cloneRepository, openServerProject } from '../forge/clone'

/** Репозиторий «по месту»: активного файла, иначе первый с изменениями, иначе первый. */
export function currentRepo(): GitRepoInfo | undefined {
  const { repos } = useGit.getState()
  const file = activeFilePath()
  return (file && repoOfPath(file)) || repos.find((r) => changeCount(r.status) > 0) || repos[0]
}

function withRepo(fn: (r: GitRepoInfo) => unknown): () => void {
  return () => {
    const r = currentRepo()
    if (!r) return void notify('info', t('В рабочей области нет репозиториев Git'))
    void fn(r)
  }
}

export function registerGitCommands(): () => void {
  return registerCommands([
    { id: 'git.refresh', title: t('Обновить состояние Git'), category: 'Git', run: () => useGit.getState().load(true) },
    { id: 'git.clone', title: t('Клонировать репозиторий…'), category: 'Git', run: () => void cloneRepository() },
    { id: 'forge.openProject', title: t('Открыть проект на сервере…'), category: 'Git', run: () => void openServerProject() },
    { id: 'git.branch', title: t('Переключить или создать ветку…'), category: 'Git', run: withRepo((r) => pickBranch(r.root)) },
    { id: 'git.fetch', title: t('Получить (fetch)'), category: 'Git', run: withRepo((r) => sync(r.root, 'fetch')) },
    { id: 'git.pull', title: t('Получить и слить (pull)'), category: 'Git', run: withRepo((r) => sync(r.root, 'pull')) },
    { id: 'git.push', title: t('Отправить (push)'), category: 'Git', run: withRepo((r) => sync(r.root, 'push')) },
    { id: 'git.history', title: t('История коммитов'), category: 'Git', run: withRepo((r) => openHistory(r.root)) },
    {
      id: 'git.fileHistory',
      title: t('История файла'),
      category: 'Git',
      when: () => !!activeFilePath() && !!repoOfPath(activeFilePath()!),
      run: () => {
        const f = activeFilePath()!
        const r = repoOfPath(f)!
        openHistory(r.root, f.slice(r.root.length + 1).replace(/\\/g, '/'))
      },
    },
    {
      id: 'git.openChanges',
      title: t('Открыть изменения файла'),
      category: 'Git',
      when: () => !!activeFilePath() && !!repoOfPath(activeFilePath()!),
      run: () => {
        const f = activeFilePath()!.toLowerCase()
        const r = repoOfPath(f)!
        const c = r.status?.changes.find((x) => x.abs.toLowerCase() === f)
        const s = r.status?.staged.find((x) => x.abs.toLowerCase() === f)
        if (c) openChange(r.root, c, 'changes', {})
        else if (s) openChange(r.root, s, 'staged', {})
        else notify('info', t('В этом файле нет изменений относительно индекса и HEAD'))
      },
    },
  ])
}

/** Строка состояния: ветка текущего репозитория и счётчики синхронизации. */
export function syncGitStatus(): void {
  const status = useStatus.getState()
  const render = () => {
    const r = currentRepo()
    const st = r?.status
    if (!r || !st) {
      status.removeItem('git.branch')
      status.removeItem('git.sync')
      return
    }
    const dirty = changeCount(st) > 0
    const name = st.head ?? (st.oid ? st.oid.slice(0, 8) : t('нет коммитов'))
    status.setItem({
      id: 'git.branch',
      alignment: 'left',
      priority: 900,
      text: `$(git-branch) ${name}${dirty ? '*' : ''}${st.state ? ` (${st.state === 'merging' ? t('слияние') : st.state})` : ''}`,
      tooltip: [
        `${r.name} — ${r.root}`,
        st.upstream ? t('Ветка {name} → {upstream}', { name, upstream: st.upstream }) : t('Ветка {name} (не связана с удалённой)', { name }),
        t('Изменений: {n}', { n: changeCount(st) }),
        t('Щелчок — переключить или создать ветку'),
      ].join('\n'),
      command: 'git.branch',
      kind: st.state ? 'warning' : 'normal',
    })
    const busy = Object.values(useGit.getState().ops).some((o) => o.root.toLowerCase() === r.root.toLowerCase())
    const counts = `${st.behind}↓ ${st.ahead}↑`
    status.setItem({
      id: 'git.sync',
      alignment: 'left',
      priority: 899,
      text: busy ? '$(sync~spin)' : st.upstream ? `$(sync) ${counts}` : '$(cloud-upload)',
      tooltip: st.upstream
        ? `${t('Позади на {behind}, впереди на {ahead} ({upstream})', { behind: st.behind, ahead: st.ahead, upstream: st.upstream })}\n${st.behind ? t('Щелчок — получить и слить (pull)') : st.ahead ? t('Щелчок — отправить (push)') : t('Щелчок — получить (fetch)')}`
        : t('Ветка не связана с удалённой — щелчок отправит её (push)'),
      command: st.upstream ? (st.behind ? 'git.pull' : st.ahead ? 'git.push' : 'git.fetch') : 'git.push',
    })
  }
  // черновик сообщения меняется на каждое нажатие — строке состояния нужны только статусы и операции
  useGit.subscribe((s, prev) => {
    if (s.repos !== prev.repos || s.ops !== prev.ops) render()
  })
  const attach = () => {
    const api = getDockApi()
    if (!api) return void setTimeout(attach, 300)
    api.onDidActivePanelChange(render)
    render()
  }
  attach()
  void useGit.getState().load()
}

/**
 * После хода агента, который правил файлы, — подсказка «Закоммитить изменения?». Коммит сам
 * не делается никогда: кнопки открывают панель Git или готовят коммит (индекс + ✨ сообщение).
 */
export function installAgentCommitHint(): void {
  const edited = new Set<string>()
  onAgentEvent((env) => {
    const e = env.event
    if (e.type === 'tool.started' && (e.kind === 'edit' || e.kind === 'write')) edited.add(env.sessionId)
    if (e.type !== 'turn.completed' || !edited.has(env.sessionId)) return
    edited.delete(env.sessionId)
    const cwd = getChat(env.sessionId).info?.cwd
    if (!cwd) return
    const r = repoOfPath(cwd)
    if (!r) return
    // статус свежий — правки агента могли ещё не дойти событием
    void useGit
      .getState()
      .refreshRoots([r.root])
      .then(() => {
        const info = useGit.getState().repos.find((x) => x.root === r.root)
        const n = changeCount(info?.status ?? null)
        if (!n) return
        notify('info', t('Агент изменил файлы в «{repo}» — изменений: {n}. Закоммитить изменения?', { repo: r.name, n }), [
          {
            label: t('Открыть Git'),
            run: () => useLayout.getState().showContainer('git'),
          },
          {
            label: t('Проиндексировать всё и ✨'),
            run: async () => {
              useLayout.getState().showContainer('git')
              const st = info!.status!
              if (await stage(r.root, [...st.changes, ...st.untracked].map((c) => c.path))) {
                const text = await generateMessage(r.root)
                if (text) useGit.getState().setDraft(r.root, text)
              }
            },
          },
        ])
      })
  })
}

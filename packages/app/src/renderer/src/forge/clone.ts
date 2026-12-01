import type { ForgeConnectionInfo, ForgeProject } from '@efpat/shared/forge'
import { t } from '@efpat/shared/i18n'
import { executeCommand } from '../commands/registry'
import { invoke, type IpcError } from '../ipc'
import { useApp } from '../state/app'
import { notify } from '../state/notify'
import { askText, confirm } from '../workbench/Dialogs'
import { useQuickInput, type QuickItem } from '../workbench/quickStore'
import { useGit } from '../git/store'
import { useForge } from './store'
import { openForgeProject, openGitServers } from './actions'
import { isMac } from '../platform'

/**
 * «Клонировать репозиторий…»: откуда (подключённый сервер или адрес) → проект → SSH или HTTPS → папка → имя.
 * Сам клон и все проверки — в main (git.clone); прогресс — строкой в панели Git, отмена — там же.
 * «Открыть проект на сервере…» — тот же выбор проекта, но без клона: вкладка проекта на «Файлах».
 */

const KIND_LABEL = { gitlab: 'GitLab', github: 'GitHub' } as const

function pick(placeholder: string, items: QuickItem[] | Promise<QuickItem[]>): void {
  useQuickInput.getState().showPick({ placeholder, items })
}

/** Имя папки по адресу: последняя часть пути без `.git` (main очистит имя окончательно). */
function nameFromUrl(url: string): string {
  return (
    url
      .trim()
      .replace(/[?#].*$/, '')
      .replace(/\/+$/, '')
      .split(/[/:\\]/)
      .pop()
      ?.replace(/\.git$/i, '') ?? ''
  )
}

/** Куда по умолчанию: первая папка рабочей области, которая сама не репозиторий (клон найдётся без её смены). */
function defaultParent(): string | undefined {
  const folders = useApp.getState().workspace?.folders ?? []
  const roots = new Set(useGit.getState().repos.map((r) => r.root.toLowerCase()))
  return folders.find((f) => !roots.has(f.toLowerCase())) ?? folders[0]
}

export async function cloneRepository(): Promise<void> {
  if (!useForge.getState().loaded) await useForge.getState().load().catch(() => undefined)
  const conns = useForge.getState().list
  pick(t('Откуда клонировать'), [
    ...conns.map((c) => ({
      id: c.id,
      label: `${KIND_LABEL[c.kind]} · ${c.webHost}`,
      description: c.user ? `@${c.user.username}` : undefined,
      detail: t('выбрать проект из списка сервера'),
      icon: c.kind === 'github' ? 'github' : 'source-control',
      run: () => pickProject(c, chooseProtocol),
    })),
    { id: 'url', label: t('Вставить адрес репозитория…'), detail: t('ssh или https'), icon: 'link', run: () => void fromUrl() },
  ])
}

type OnProject = (p: ForgeProject, c: ForgeConnectionInfo) => void

function projectItems(c: ForgeConnectionInfo, onPick: OnProject, search?: string): Promise<QuickItem[]> {
  return invoke('forge.projects', { conn: c.id, ...(search ? { search } : {}) })
    .then((page): QuickItem[] => [
      ...page.items.map((p) => ({
        id: p.fullPath,
        label: p.fullPath,
        description: p.archived ? t('в архиве') : undefined,
        detail: p.description,
        icon: 'repo',
        run: () => onPick(p, c),
      })),
      { id: '__search', label: t('Искать на сервере…'), detail: page.next ? t('показаны последние активные проекты') : undefined, icon: 'search', run: () => void searchProjects(c, onPick) },
    ])
    .catch((e: Error) => {
      notify('error', e.message)
      return []
    })
}

function pickProject(c: ForgeConnectionInfo, onPick: OnProject): void {
  pick(t('Проект на {host}', { host: c.webHost }), projectItems(c, onPick))
}

async function searchProjects(c: ForgeConnectionInfo, onPick: OnProject): Promise<void> {
  const q = await askText(t('Поиск проектов'), t('Часть имени или пути проекта на {host}', { host: c.webHost }), '')
  if (!q?.trim()) return
  pick(t('Проекты «{q}» на {host}', { q: q.trim(), host: c.webHost }), projectItems(c, onPick, q.trim()))
}

/** «Открыть проект на сервере…»: сервер (если их несколько) → проект → вкладка проекта на «Файлах». */
export async function openServerProject(connId?: string): Promise<void> {
  if (!useForge.getState().loaded) await useForge.getState().load().catch(() => undefined)
  const conns = useForge.getState().list
  const toFiles: OnProject = (p, c) => openForgeProject(c.id, p.fullPath, 'files')
  const one = conns.find((c) => c.id === connId) ?? (conns.length === 1 ? conns[0] : undefined)
  if (one) return pickProject(one, toFiles)
  if (!conns.length) {
    notify('info', t('Сначала подключите сервер в «Аккаунтах» → «Git-серверы»'), [{ label: t('Подключить сервер…'), run: () => openGitServers() }])
    return
  }
  pick(
    t('Сервер'),
    conns.map((c) => ({
      id: c.id,
      label: `${KIND_LABEL[c.kind]} · ${c.webHost}`,
      description: c.user ? `@${c.user.username}` : undefined,
      icon: c.kind === 'github' ? 'github' : 'source-control',
      run: () => pickProject(c, toFiles),
    })),
  )
}

function chooseProtocol(p: ForgeProject): void {
  pick(t('Как клонировать {name}', { name: p.fullPath }), [
    { id: 'ssh', label: 'SSH', description: p.sshUrl, detail: t('по вашему SSH-ключу — рекомендуется'), icon: 'key', run: () => void finish(p.sshUrl, p.name) },
    { id: 'https', label: 'HTTPS', description: p.httpUrl, detail: t('вход спросит Git Credential Manager'), icon: 'globe', run: () => void finish(p.httpUrl, p.name) },
  ])
}

async function fromUrl(): Promise<void> {
  const url = await askText(t('Клонировать репозиторий'), t('Адрес репозитория (ssh или https)'), '', 'git@gitlab.com:group/project.git')
  if (!url?.trim()) return
  await finish(url.trim(), nameFromUrl(url))
}

async function finish(url: string, suggested: string): Promise<void> {
  const parent = await invoke('dialog.pickFolder', { title: t('Куда клонировать: папка, в которой появится репозиторий'), defaultPath: defaultParent() })
  if (!parent) return
  const name = await askText(t('Имя папки'), t('Папка репозитория внутри {parent}', { parent }), suggested || nameFromUrl(url))
  if (!name?.trim()) return
  const opId = crypto.randomUUID()
  try {
    const r = await invoke('git.clone', { url, parent, name: name.trim(), opId })
    if (r.warning) notify('warning', r.warning)
    notify('info', t('Клонировано в {path}. Папка отмечена недоверенной: хуки, MCP и настройки проекта не загрузятся, пока вы её не доверите.', { path: r.path }))
    if (r.inWorkspace) return void useGit.getState().load()
    const choice = await confirm(
      t('Клон вне рабочей области'),
      t('Папка {path} не видна в панели Git. Добавить её в рабочую область? Набор папок сменится — вместе с ним и раскладка вкладок.', { path: r.path }),
      [
        { id: 'add', label: t('Добавить в рабочую область'), primary: true },
        { id: 'show', label: isMac() ? t('Показать в Finder') : t('Показать в Проводнике') },
        { id: 'cancel', label: t('Закрыть') },
      ],
    )
    if (choice === 'add') await invoke('workspace.open', { folders: [...(useApp.getState().workspace?.folders ?? []), r.path] })
    else if (choice === 'show') await invoke('shell.showItemInFolder', { path: r.path })
  } catch (e) {
    const err = e as IpcError
    if (err.code === 'CANCELLED') return
    if (err.code === 'CLONE_HOST_KEY') {
      const host = /@([^:/]+)[:/]/.exec(url)?.[1] ?? /^ssh:\/\/(?:[^@/]+@)?([^:/]+)/.exec(url)?.[1] ?? ''
      notify('error', err.message, [
        { label: t('Открыть терминал'), run: () => void executeCommand('terminal.new') },
        { label: t('Скопировать команду'), run: () => void navigator.clipboard.writeText(`ssh -T git@${host}`) },
      ])
    } else notify('error', err.message)
  }
}

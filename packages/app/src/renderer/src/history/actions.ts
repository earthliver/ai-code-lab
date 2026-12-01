import type { SessionDetails, SessionMeta } from '@efpat/shared/history'
import type { IDockviewPanel } from 'dockview-react'
import { getDockApi, openEditor, pinEditor } from '../editors/registry'
import { getChat } from '../chat/store'
import type { ChatParams } from '../editors/chat/ChatEditor'
import { invoke } from '../ipc'
import { notify } from '../state/notify'
import { askText, confirm } from '../workbench/Dialogs'
import type { MenuEntry } from '../workbench/ContextMenu'
import { useApp } from '../state/app'
import { engineCall } from '../engine/client'
import { accountById } from '../accounts/store'
import { claudeChatTarget } from '../accounts/chat'
import { MAIN_CLAUDE_ID, accountUsable } from '@efpat/shared/accounts'
import type { ProviderKind } from '@efpat/shared/agent'
import { t } from '@efpat/shared/i18n'
import { historyCall, useHistory } from './client'
import { escapeRawHtml } from '../markdown/rawHtml'
import { fsRoot } from '../files/paths'

/** Можно ли продолжить сессию в чате: журнал Claude Code или чат приложения. */
export function canResumeSession(meta: SessionMeta): boolean {
  return (meta.source === 'claude' || meta.source === 'app') && !meta.historyOnly && !!meta.nativeId
}

interface AppTranscriptMeta {
  provider: ProviderKind
  accountId?: string
  accountLabel?: string
  model?: string
  cwd?: string
}

/** Чат приложения (API, локальная модель, Grok): провайдер и аккаунт — из первой строки его журнала. */
async function appChatParams(meta: SessionMeta, quiet = false): Promise<Partial<ChatParams> | null> {
  const warn = (text: string) => {
    if (!quiet) notify('warning', text)
    return null
  }
  const m = await engineCall<AppTranscriptMeta | null>('transcript.meta', { id: meta.nativeId }).catch(() => null)
  if (!m) return warn(t('Журнал этого чата не найден — продолжить нельзя'))
  const a = accountById(m.accountId)
  if (!a) return warn(t('Аккаунт «{name}» удалён — откройте новый чат с другим аккаунтом', { name: m.accountLabel ?? m.provider }))
  const why = accountUsable(a)
  if (why) return warn(`${a.label}: ${why}`)
  // Codex — агент: продолжение поднимает тот же разговор (id журнала = id разговора Codex)
  if (m.provider === 'codex-chatgpt') {
    const mode = useApp.getState().settings?.chat.mode
    return { provider: m.provider, accountId: a.id, surface: 'agent', model: m.model, cwd: m.cwd ?? meta.cwd ?? fallbackCwd(), mode: mode === 'plan' ? 'default' : mode }
  }
  return { provider: m.provider, accountId: a.id, surface: 'chat', model: m.model, cwd: m.cwd ?? meta.cwd ?? fallbackCwd() }
}

export interface TranscriptParams {
  key: string
  /** транскрипт субагента */
  agentId?: string
  title?: string
  /** прокрутить к записи (совпадение поиска, запрос из ленты) */
  focusUuid?: string
  /** модель последнего ответа — значок вкладки (ставит сама вкладка после загрузки) */
  model?: string
  /** чат, которым сессию продолжают прямо в этой вкладке (поле ввода под транскриптом) */
  chat?: ChatParams
  /** чат открыт этой вкладкой (закрыть его вместе с ней); false — подключились к чату другой вкладки */
  chatOwned?: boolean
}

// «Продолжить» ставит курсор в поле ввода транскрипта: вкладка может быть ещё не открыта или уже открыта
const composerFocus = new Set<string>()
export const COMPOSER_FOCUS_EVENT = 'efpat:transcript-composer-focus'

/** Попросить вкладку транскрипта сессии key поставить курсор в поле ввода (сейчас или как откроется). */
export function requestComposerFocus(key: string): void {
  composerFocus.add(key)
  window.dispatchEvent(new CustomEvent(COMPOSER_FOCUS_EVENT, { detail: key }))
}

/** Забрать просьбу о фокусе (вкладка транскрипта при открытии и по событию). */
export function takeComposerFocus(key: string): boolean {
  return composerFocus.delete(key)
}

export interface SearchParams {
  query?: string
  scope?: string
}

export function openTranscript(p: TranscriptParams, opts: { preview?: boolean; side?: boolean } = {}): void {
  openEditor('transcript', p, opts)
}

export function openSearch(query = ''): void {
  openEditor('search', { query } satisfies SearchParams)
}

function fallbackCwd(): string {
  return useApp.getState().workspace?.folders[0] ?? useApp.getState().info?.paths.home ?? fsRoot()
}

/**
 * Сессию сейчас пишет VS Code или CLI — продолжение в двух местах сразу запутает историю.
 * 'none' — не живая; 'fork' — форк уже открыт (с draft, если он есть).
 */
async function askLive(meta: SessionMeta, draft?: string): Promise<'none' | 'go' | 'fork' | 'cancel'> {
  const live = useHistory.getState().live.find((l) => l.key === meta.key)
  if (!live) return 'none'
  const r = await confirm(
    t('Сессия открыта в другом месте'),
    t('Эту сессию сейчас ведёт {app} (процесс {pid}).', { app: live.entrypoint?.includes('vscode') ? 'VS Code' : 'Claude Code', pid: live.pid }),
    [
      { id: 'fork', label: t('Форк — новая ветка'), primary: true },
      { id: 'go', label: t('Всё равно продолжить') },
      { id: 'cancel', label: t('Отмена') },
    ],
    'cancel',
    t('Если писать в одну сессию из двух мест, ответы перемешаются. Форк создаёт копию истории и продолжает её отдельно.'),
  )
  if (r === 'fork') {
    // из поля ввода — форк сразу с этим сообщением
    forkSession(meta, undefined, draft, !!draft)
    return 'fork'
  }
  return r === 'go' ? 'go' : 'cancel'
}

async function guardLive(meta: SessionMeta): Promise<boolean> {
  const r = await askLive(meta)
  return r === 'none' || r === 'go'
}

/** Перед первой отправкой из транскрипта: живую сессию пишет другое приложение — спросить (форк / всё равно / отмена). */
export function confirmLiveContinue(meta: SessionMeta, draft: string): Promise<'none' | 'go' | 'fork' | 'cancel'> {
  return askLive(meta, draft)
}

/** Вкладка, где эту сессию уже ведёт приложение: чат или транскрипт с подключённым чатом. */
export function openChatPanelOf(nativeId: string | null): IDockviewPanel | undefined {
  if (!nativeId) return undefined
  return getDockApi()?.panels.find((p) => {
    const c = p.params as Partial<ChatParams & TranscriptParams> | undefined
    if (!c) return false
    if (c.chat) return !c.chat.fork && (c.chat.nativeId === nativeId || getChat(c.chat.chatId).info?.nativeId === nativeId)
    return !!c.chatId && !c.fork && (c.nativeId === nativeId || getChat(c.chatId).info?.nativeId === nativeId)
  })
}

/**
 * Чей вход продолжает сессию Claude Code: её журнал в папке доп. аккаунта Claude — этот аккаунт (журнал лежит только
 * там), иначе основной вход (в сборке для коллег — агент на ключе Claude API).
 */
function claudeTargetOf(meta: SessionMeta, quiet = false): ReturnType<typeof claudeChatTarget> {
  if (!meta.account || meta.account === MAIN_CLAUDE_ID) return claudeChatTarget(quiet)
  const a = accountById(meta.account)
  const why = a ? accountUsable(a) : t('аккаунт удалён')
  if (!a || why) {
    if (!quiet) notify('warning', t('Сессия аккаунта Claude «{name}»: {why} — продолжить нельзя', { name: a?.label ?? meta.account, why: why ?? '' }))
    return null
  }
  return { provider: 'claude-subscription', accountId: a.id, model: undefined }
}

/** Параметры чата, продолжающего сессию (та же сессия, исходная папка); вкладку не открывает. quiet — без подсказок. */
export async function sessionChatParams(meta: SessionMeta, quiet = false): Promise<ChatParams | null> {
  if (meta.source === 'app') {
    const p = await appChatParams(meta, quiet)
    return p ? ({ chatId: crypto.randomUUID(), ...p, nativeId: meta.nativeId!, title: meta.title } as ChatParams) : null
  }
  // основной вход Claude Code (доп. аккаунт — тем же аккаунтом); в сборке для коллег — агент на ключе Claude API
  const target = claudeTargetOf(meta, quiet)
  if (!target) return null
  const { model: _model, ...account } = target
  const s = useApp.getState().settings?.chat
  return { chatId: crypto.randomUUID(), ...account, cwd: meta.cwd ?? fallbackCwd(), nativeId: meta.nativeId!, title: meta.title, effort: s?.effort, mode: s?.mode }
}

/**
 * Продолжить сессию: транскрипт с полем ввода внизу — история перед глазами, ответы идут ниже в той же вкладке.
 * Если сессию уже ведёт вкладка приложения — туда, а не вторая вкладка в тот же журнал.
 */
export async function continueSession(meta: SessionMeta): Promise<void> {
  if (!canResumeSession(meta)) {
    notify('warning', t('У этой сессии нет журнала — продолжить нельзя. Можно повторить запрос в новом чате.'))
    return
  }
  const open = openChatPanelOf(meta.nativeId)
  if (open) {
    open.api.setActive()
    if ((open.params as Partial<TranscriptParams>).chat) requestComposerFocus(meta.key)
    return
  }
  openTranscript({ key: meta.key, title: meta.title })
  requestComposerFocus(meta.key)
}

/** Продолжить в отдельной вкладке чата (без истории в ленте — модель её помнит). */
export async function continueInChatTab(meta: SessionMeta): Promise<void> {
  if (!canResumeSession(meta)) {
    notify('warning', t('У этой сессии нет журнала — продолжить нельзя. Можно повторить запрос в новом чате.'))
    return
  }
  const open = openChatPanelOf(meta.nativeId)
  if (open) {
    open.api.setActive()
    return
  }
  if (meta.source !== 'app' && !(await guardLive(meta))) return
  const p = await sessionChatParams(meta)
  if (p) openEditor('chat', p)
}

// щелчок, второй щелчок и двойной щелчок приходят, пока первый ещё готовит вкладку: второй чат не поднимаем
const opening = new Map<string, { pin: boolean }>()

/**
 * Щелчок по сессии в панели «Чаты»: вкладка чата, продолжающая сессию (одиночный щелчок — превью, двойной — постоянная).
 * Транскрипт — там, где чат не открыть: нет журнала, нет аккаунта или агента, сессию сейчас пишет VS Code или CLI
 * (продолжение в двух местах перемешало бы ответы — смотреть её можно, писать — через «Продолжить»).
 */
export async function openSession(meta: SessionMeta, preview: boolean): Promise<void> {
  const busy = opening.get(meta.key)
  if (busy) {
    if (!preview) busy.pin = true
    return
  }
  const open = openChatPanelOf(meta.nativeId)
  if (open) {
    if (!preview) pinEditor(open)
    open.api.setActive()
    return
  }
  const job = { pin: !preview }
  opening.set(meta.key, job)
  try {
    const liveElsewhere = meta.source !== 'app' && useHistory.getState().live.some((l) => l.key === meta.key)
    const p = canResumeSession(meta) && !liveElsewhere ? await sessionChatParams(meta, true) : null
    // пока готовились, вкладку с этой сессией могли открыть иначе
    const now = openChatPanelOf(meta.nativeId)
    if (now) {
      if (job.pin) pinEditor(now)
      now.api.setActive()
    } else if (p) openEditor('chat', p, { preview: !job.pin })
    else openTranscript({ key: meta.key, title: meta.title }, { preview: !job.pin })
  } finally {
    opening.delete(meta.key)
  }
}

/**
 * Форк: новая сессия с копией истории. atUuid — последняя запись, которую оставить
 * (у запроса это его parent — «с этого запроса заново»); без atUuid — вся история.
 */
export function forkSession(meta: SessionMeta, atUuid?: string | null, draft?: string, autoSend = false): void {
  if (!meta.nativeId || meta.historyOnly) {
    notify('warning', t('У этой сессии нет журнала — форк невозможен'))
    return
  }
  if (atUuid === null) {
    // форк с первого запроса — это просто новый чат с тем же текстом
    retryInNewChat(draft ?? '', meta.cwd, autoSend)
    return
  }
  if (meta.source === 'app') {
    void appChatParams(meta).then((p) => {
      if (p)
        openEditor('chat', {
          chatId: crypto.randomUUID(),
          ...p,
          nativeId: meta.nativeId!,
          fork: true,
          atMessageId: atUuid,
          title: t('Форк: {title}', { title: meta.title }).slice(0, 60),
          draft,
          autoSend: autoSend || undefined,
        } as ChatParams)
    })
    return
  }
  const target = claudeTargetOf(meta)
  if (!target) return
  const { model: _model, ...account } = target
  openEditor('chat', {
    chatId: crypto.randomUUID(),
    ...account,
    cwd: meta.cwd ?? fallbackCwd(),
    nativeId: meta.nativeId,
    fork: true,
    atMessageId: atUuid,
    title: t('Форк: {title}', { title: meta.title }).slice(0, 60),
    draft,
    autoSend: autoSend || undefined,
  } satisfies ChatParams)
}

/** Новый чат с текстом: черновиком в поле ввода или (autoSend) сразу отправленным. */
export function retryInNewChat(text: string, cwd?: string | null, autoSend = false): void {
  const s = useApp.getState().settings?.chat
  const target = claudeChatTarget()
  if (!target) return
  openEditor('chat', {
    chatId: crypto.randomUUID(),
    ...target,
    cwd: cwd ?? fallbackCwd(),
    effort: s?.effort,
    mode: s?.mode,
    draft: text,
    autoSend: autoSend || undefined,
  } satisfies ChatParams)
}

export async function exportMarkdown(meta: SessionMeta): Promise<void> {
  try {
    // теги из текста запросов и ответов — текстом: просмотр .md показывает HTML, чат — нет
    const md = escapeRawHtml(await historyCall<string>('export.md', { key: meta.key }))
    const path = await invoke('dialog.saveText', { title: t('Экспорт сессии в Markdown'), defaultName: meta.title, text: md, ext: 'md' })
    if (path) notify('info', t('Сохранено: {path}', { path }), [{ label: t('Открыть'), run: () => openEditor('file', { path }) }])
  } catch (e) {
    notify('error', t('Экспорт не удался: {error}', { error: (e as Error).message }))
  }
}

const bump = () => useHistory.setState((s) => ({ version: s.version + 1 }))

export async function renameSession(meta: SessionMeta): Promise<void> {
  const name = await askText(t('Переименовать сессию'), t('Новое название (пусто — вернуть исходное):'), meta.renamed ? meta.title : '', meta.title)
  if (name === null) return
  await historyCall('user.rename', { key: meta.key, title: name || null })
  bump()
}

export async function editTags(meta: SessionMeta): Promise<void> {
  const input = await askText(t('Теги сессии'), t('Теги через запятую:'), meta.tags.join(', '), t('отчёты, важное'))
  if (input === null) return
  await historyCall('user.tags', { key: meta.key, tags: input.split(',').map((x) => x.trim()).filter(Boolean) })
  bump()
}

export async function toggleStar(meta: SessionMeta): Promise<void> {
  await historyCall('user.star', { key: meta.key, starred: !meta.starred })
  bump()
}

export function sessionDetails(key: string): Promise<SessionDetails> {
  return historyCall<SessionDetails>('session.get', { key })
}

/** Пункты контекстного меню сессии (панель «История», результаты поиска, шапка транскрипта). */
export function sessionMenu(meta: SessionMeta): MenuEntry[] {
  const canResume = canResumeSession(meta)
  return [
    { label: t('Открыть транскрипт'), hint: t('Вкладка со всей перепиской сессии'), icon: 'book', run: () => openTranscript({ key: meta.key, title: meta.title }) },
    {
      label: t('Продолжить в чате'),
      hint: t('Писать дальше в этой же сессии: история остаётся перед глазами, поле ввода — под ней'),
      icon: 'comment-discussion',
      run: () => void continueSession(meta),
      disabled: !canResume,
    },
    {
      label: t('Продолжить в отдельной вкладке чата'),
      hint: t('Писать дальше в этой же сессии, но в новой вкладке: лента начнётся с чистого листа, модель историю помнит'),
      icon: 'comment',
      run: () => void continueInChatTab(meta),
      disabled: !canResume,
    },
    {
      label: t('Форк сессии'),
      hint: t('Новая сессия с копией этой истории, исходная не меняется'),
      icon: 'repo-forked',
      run: () => forkSession(meta),
      disabled: !canResume,
    },
    { separator: true },
    {
      label: meta.starred ? t('Убрать звезду') : t('Отметить звездой'),
      hint: t('Сессии со звездой отбирает кнопка «Только со звездой» в панели «Чаты»'),
      icon: meta.starred ? 'star-full' : 'star-empty',
      run: () => void toggleStar(meta),
    },
    { label: t('Переименовать…'), hint: t('Своё название в списках и на вкладке; журнал Claude Code не меняется'), icon: 'edit', run: () => void renameSession(meta) },
    { label: t('Теги…'), hint: t('Метки сессии: по ним отбирается список в панели «Чаты»'), icon: 'tag', run: () => void editTags(meta) },
    { separator: true },
    { label: t('Экспорт в Markdown…'), hint: t('Сохранить переписку файлом .md'), icon: 'markdown', run: () => void exportMarkdown(meta) },
    {
      label: t('Копировать id сессии'),
      hint: t('Идентификатор журнала Claude Code: по нему сессию продолжают в терминале, claude --resume <id>'),
      icon: 'copy',
      run: () => void navigator.clipboard.writeText(meta.nativeId ?? meta.key),
      disabled: !meta.nativeId,
    },
  ]
}

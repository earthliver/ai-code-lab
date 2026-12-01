import type { RewindResult } from '@efpat/shared/agent'
import type { SessionDetails, SessionMeta, TranscriptView } from '@efpat/shared/history'
import { t, tp } from '@efpat/shared/i18n'
import { claudeChatTarget } from '../accounts/chat'
import { engineCall } from '../engine/client'
import { relativePath } from '../files/paths'
import { historyCall } from '../history/client'
import { forkSession } from '../history/actions'
import { notify } from '../state/notify'
import { confirm } from '../workbench/Dialogs'

/** Сколько файлов перечислять в вопросе (остальные — числом). */
const SHOWN_FILES = 12

/** Почему откатить нельзя — по-человечески. */
function whyNot(r: RewindResult): string {
  // без «Claude Code» в тексте: строка видна и в сборке для коллег
  if (!r.error || /no file checkpoint/i.test(r.error)) return t('У этого запроса нет точки отката: агент не сохранял файлы на нём.')
  return r.error
}

export interface RewindTarget {
  /** чат движка, через процесс которого идёт откат (у транскрипта без чата — временный) */
  chatId: string
  cwd: string
  /** uuid сообщения пользователя в журнале (у запросов этого запуска — id элемента ленты) */
  messageId: string
  text: string
  /** откатить и переписку: новая сессия с историей до этого запроса; нет — кнопки «и переписку» нет */
  fork?: () => Promise<boolean> | boolean
  /** сессию сейчас ведёт другое приложение (CLI, VS Code) — предупредить */
  live?: boolean
  /** откат идёт через открытый чат — агенту сообщат с ближайшим сообщением (у временной сессии — нет) */
  tellsAgent?: boolean
}

/**
 * «Откатить к этому запросу»: предпросмотр (какие файлы, сколько строк) → вопрос → откат файлов к состоянию до
 * запроса и, по выбору, форк переписки с этого запроса (текст запроса — в поле ввода новой вкладки).
 */
export async function rewindToPrompt(target: RewindTarget): Promise<void> {
  let preview: RewindResult
  try {
    preview = await engineCall<RewindResult>('agent.rewindFiles', { chatId: target.chatId, messageId: target.messageId, dryRun: true })
  } catch (e) {
    notify('error', (e as Error).message)
    return
  }
  if (!preview.canRewind) {
    notify('warning', whyNot(preview))
    return
  }
  // папка чата бывает с прямыми косыми, пути Claude Code — с обратными
  const files = (preview.files ?? []).map((f) => relativePath(target.cwd, f))
  // числа для tp() — переменными: сканер переводов не разбирает `.length` в первом аргументе
  const count = files.length
  const more = count - SHOWN_FILES
  const prompt = target.text.replace(/\s+/g, ' ').trim().slice(0, 80) + (target.text.length > 80 ? '…' : '')
  const buttons = [
    ...(files.length ? [{ id: 'files', label: t('Откатить файлы'), primary: true }] : []),
    ...(target.fork ? [{ id: 'both', label: files.length ? t('Файлы и переписку (форк)') : t('Начать заново с этого запроса (форк)'), primary: !files.length }] : []),
    { id: 'cancel', label: t('Отмена') },
  ]
  if (buttons.length === 1) {
    notify('info', t('После этого запроса агент не менял файлы — откатывать нечего.'))
    return
  }
  const list = files.slice(0, SHOWN_FILES).join('\n') + (more > 0 ? `\n${tp(more, '…и ещё {n} файл|…и ещё {n} файла|…и ещё {n} файлов')}` : '')
  const detail = [
    list,
    t('Откатываются только правки самого агента (запись и правка файлов). Команды Bash, git и ваши правки не откатываются.'),
    target.tellsAgent === false
      ? t('Агент об откате не узнает: если продолжите эту сессию, скажите ему перечитать файлы.')
      : t('Агенту об откате сообщат с ближайшим сообщением.'),
    target.live ? t('Сессию сейчас ведёт другое приложение (терминал или VS Code) — файлы откатятся и для него.') : '',
  ]
    .filter(Boolean)
    .join('\n\n')
  const message = files.length
    ? t('Файлы вернутся к состоянию до запроса «{prompt}»: {files}, строк +{ins} −{del}.', {
        prompt,
        files: tp(count, '{n} файл|{n} файла|{n} файлов'),
        ins: preview.insertions ?? 0,
        del: preview.deletions ?? 0,
      })
    : t('После запроса «{prompt}» агент не менял файлы.', { prompt })
  const answer = await confirm(t('Откатить к этому запросу'), message, buttons, 'cancel', files.length ? detail : undefined)
  if (answer === 'cancel') return
  if (files.length) {
    let done: RewindResult
    try {
      done = await engineCall<RewindResult>('agent.rewindFiles', { chatId: target.chatId, messageId: target.messageId, dryRun: false })
    } catch (e) {
      notify('error', (e as Error).message)
      return
    }
    if (!done.canRewind) {
      notify('error', t('Файлы не откачены: {why}', { why: whyNot(done) }))
      return
    }
    const skipped = done.skippedLinks ?? 0
    notify(
      skipped ? 'warning' : 'info',
      skipped
        ? t('Файлы откачены, кроме {n}: ссылки и не обычные файлы не трогаются.', { n: skipped })
        : tp(count, 'Откачен {n} файл|Откачено {n} файла|Откачено {n} файлов'),
    )
  }
  if (answer === 'both' && target.fork) await target.fork()
}

/**
 * Откат из транскрипта без подключённого чата: временная сессия движка продолжает эту сессию (процесс поднимается без
 * сообщений, проба scripts/spikes/rewind) и закрывается после отката. Агенту никто не сообщит — сказано в вопросе.
 */
export async function rewindInSession(meta: SessionMeta, prompt: { messageId: string; text: string; fork?: RewindTarget['fork']; live?: boolean }): Promise<void> {
  const target = claudeChatTarget()
  if (!target) return
  if (!meta.nativeId || !meta.cwd) {
    notify('warning', t('У этой сессии нет журнала или рабочей папки — откатить файлы нельзя'))
    return
  }
  const chatId = `rewind-${crypto.randomUUID()}`
  try {
    await engineCall('agent.open', {
      chatId,
      provider: target.provider,
      accountId: target.accountId,
      surface: target.surface,
      cwd: meta.cwd,
      replayHistory: false,
      origin: { type: 'resume', nativeId: meta.nativeId },
    })
    await rewindToPrompt({ ...prompt, chatId, cwd: meta.cwd, tellsAgent: false })
  } catch (e) {
    notify('error', (e as Error).message)
  } finally {
    void engineCall('agent.close', { chatId }).catch(() => undefined)
  }
}

/**
 * Форк переписки живого чата с его запроса: точка форка (запись перед запросом) — из индекса истории, куда запрос
 * попадает через секунды после отправки. Текст запроса встаёт в поле ввода новой вкладки, не отправляется.
 */
export async function forkAtPrompt(nativeId: string, promptUuid: string, text: string): Promise<boolean> {
  const key = `claude:${nativeId}`
  const [details, view] = await Promise.all([
    historyCall<SessionDetails>('session.get', { key }).catch(() => null),
    historyCall<TranscriptView>('transcript', { key, agentId: '' }).catch(() => null),
  ])
  const itemId = view?.byUuid[promptUuid]
  const anchor = itemId ? view?.anchors[itemId] : undefined
  if (!details?.meta || !anchor || anchor.kind !== 'prompt') {
    notify('warning', t('Этот запрос ещё не попал в историю — форк переписки будет доступен через несколько секунд.'))
    return false
  }
  forkSession(details.meta, anchor.parent ?? null, text)
  return true
}

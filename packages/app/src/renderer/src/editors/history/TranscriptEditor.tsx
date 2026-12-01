import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ToEndButton } from '../chat/ToEndButton'
import { useVirtualizer } from '@tanstack/react-virtual'
import type { SubagentInfo, TranscriptItem } from '@efpat/shared/agent'
import type { SessionDetails, TranscriptView } from '@efpat/shared/history'
import { openEditor, type EditorProps } from '../registry'
import { FeedCwd, ItemView } from '../chat/Items'
import { RewindButton } from '../chat/RewindButton'
import { rewindInSession, rewindToPrompt } from '../../chat/rewind'
import { Critter } from '../chat/Critters'
import { InteractionCard } from '../chat/Interactions'
import type { ChatParams } from '../chat/ChatEditor'
import { TranscriptComposer, dropFrozen, ensureChatOpen, freezeView, frozenView, useChatFeed } from './TranscriptChat'
import { emptySnapshot } from '../../chat/snapshot'
import { CacheTimer } from '../chat/CacheTimer'
import { hasHourCache } from '../../chat/cacheRule'
import { markActive } from '../../chat/store'
import { SubagentsRow } from './SubagentsRow'
import { PromptToc } from './PromptToc'
import { useSelectionOverlay } from '../selectionPort'
import { useAgent } from '../../agent/store'
import { historyCall, useHistory } from '../../history/client'
import {
  COMPOSER_FOCUS_EVENT,
  canResumeSession,
  continueSession,
  exportMarkdown,
  forkSession,
  openTranscript,
  retryInNewChat,
  sessionDetails,
  sessionMenu,
  takeComposerFocus,
  toggleStar,
  type TranscriptParams,
} from '../../history/actions'
import { t } from '@efpat/shared/i18n'
import { fmtNum, fmtTokens, fullTime, modelShort, projectName, shortTime } from '../../history/format'
import { showContextMenu } from '../../workbench/ContextMenu'
import { notify } from '../../state/notify'
import { invoke } from '../../ipc'

/**
 * Вкладка транскрипта прошлой сессии: шапка с действиями, оглавление запросов, лента на общих рендерах
 * (виртуальная — сессии бывают по 8000 элементов), поиск внутри (Ctrl+F), обновление на лету. Внизу — поле
 * ввода: сообщение продолжает эту сессию прямо здесь, ответы идут под историей (TranscriptChat.tsx).
 */
export function TranscriptEditor({ params, api }: EditorProps<TranscriptParams>) {
  const [view, setView] = useState<TranscriptView | null>(null)
  const [details, setDetails] = useState<SessionDetails | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [overrides, setOverrides] = useState<Record<string, Partial<Extract<TranscriptItem, { kind: 'tool' }>>>>({})
  const [find, setFind] = useState<string | null>(null)
  const [findPos, setFindPos] = useState(0)
  const [flash, setFlash] = useState<string | null>(null)
  const updated = useHistory((s) => s.updated)
  const version = useHistory((s) => s.version)
  const scrollRef = useRef<HTMLDivElement>(null)
  const stick = useRef(false)
  const focused = useRef(false)
  // чат, которым сессию продолжают в этой вкладке (в параметрах — переживает перезапуск)
  const [chat, setChat] = useState<ChatParams | undefined>(params.chat)
  const feed = useChatFeed(chat?.chatId)
  const [focusSignal, setFocusSignal] = useState(0)
  // кто из субагентов работает — по данным панели «Агент» (она следит за сессией активной вкладки)
  const agentData = useAgent((s) => s.data)

  const load = useCallback(async () => {
    try {
      // с подключённым чатом транскрипт заморожен: новое приходит лентой чата (см. TranscriptChat.tsx)
      const fz = chat ? frozenView(chat.chatId) : undefined
      // снимок — только после открытия чата: после перезагрузки окна движок отдаёт прошлые события заново,
      // и они должны оказаться до границы снимка (они уже есть в индексе)
      const opened = chat && !fz ? ensureChatOpen(chat) : undefined
      const [v, d] = await Promise.all([
        fz ?? historyCall<TranscriptView>('transcript', { key: params.key, agentId: params.agentId ?? '' }),
        sessionDetails(params.key),
      ])
      if (chat && !fz) {
        await opened
        freezeView(chat.chatId, v)
        // таймер кеша: последнее обращение к модели — в прошлой переписке
        markActive(chat.chatId, Object.values(v.anchors).reduce((m, a) => (a.ts > m ? a.ts : m), 0))
      }
      setView(v)
      setDetails(d)
      setError(null)
      const title = params.agentId ? `${d.subagents.find((s) => s.agentId === params.agentId)?.agentType ?? t('Субагент')}: ${d.meta?.title ?? ''}` : d.meta?.title
      // dockview сливает параметры — передаём только изменившееся (params из замыкания мог устареть)
      if (title && title !== params.title) {
        api.updateParameters({ title })
        api.setTitle(title.length > 40 ? `${title.slice(0, 39)}…` : title)
      }
      if (v.lastModel && v.lastModel !== params.model) api.updateParameters({ model: v.lastModel })
    } catch (e) {
      setError((e as Error).message)
    }
  }, [params.key, params.agentId, chat?.chatId])

  useEffect(() => {
    void load()
  }, [load])
  // живая сессия дописалась — перечитать, держась низа, если были внизу (с чатом — только шапку)
  useEffect(() => {
    if (!updated.includes(params.key)) return
    // снимок взят при запуске, когда индекс ещё не дочитал журнал, — взять заново
    if (chat && emptySnapshot(chat.chatId)) {
      dropFrozen(chat.chatId)
      void load()
    } else if (chat) void sessionDetails(params.key).then(setDetails)
    else void load()
  }, [updated])
  // переименование, звезда, теги
  useEffect(() => {
    if (view) void sessionDetails(params.key).then(setDetails)
  }, [version])

  const viewItems = useMemo(() => (view ? view.items.map((it) => (it.kind === 'tool' && overrides[it.id] ? ({ ...it, ...overrides[it.id] } as TranscriptItem) : it)) : []), [view, overrides])
  // история из индекса + то, что пришло в подключённый чат
  const items = useMemo(() => (feed.items.length ? [...viewItems, ...feed.items] : viewItems), [viewItems, feed.version, chat?.chatId])
  const nView = viewItems.length
  const subByTool = useMemo(() => {
    const m = new Map<string, SubagentInfo>()
    for (const s of details?.subagents ?? [])
      if (s.toolUseId)
        m.set(s.toolUseId, {
          taskId: s.agentId,
          toolUseId: s.toolUseId,
          description: s.description ?? '',
          agentType: s.agentType ?? undefined,
          status: s.status === 'completed' ? 'completed' : s.status === 'failed' ? 'failed' : 'stopped',
          summary: s.summary ?? undefined,
        })
    return m
  }, [details])
  const subagent = useCallback((id: string) => subByTool.get(id), [subByTool])

  const virt = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 90,
    overscan: 6,
    getItemKey: (i) => (i < nView ? items[i]!.id : `chat:${items[i]!.id}`),
  })

  // в самый низ: высоты строк виртуального списка известны только после отрисовки — повторяем, пока высота
  // ленты не перестанет расти (несколько кадров)
  // где была лента, пока вкладка была на экране; и пролистана ли вверх (кнопка «к концу»)
  const lastTop = useRef<number | null>(null)
  const [awayFromEnd, setAwayFromEnd] = useState(false)
  const scrollingToEnd = useRef(false)
  const latest = useRef({ items, virt })
  latest.current = { items, virt }
  const scrollToEnd = useCallback(() => {
    let frames = 0
    let lastHeight = -1
    const step = () => {
      const el = scrollRef.current
      const { items: list, virt: v } = latest.current
      if (!el || !list.length) return
      v.scrollToIndex(list.length - 1, { align: 'end' })
      el.scrollTop = el.scrollHeight
      if (el.scrollHeight !== lastHeight && frames++ < 12) {
        lastHeight = el.scrollHeight
        requestAnimationFrame(step)
      }
    }
    requestAnimationFrame(step)
  }, [])

  // лента внизу и поменялся размер (ширина вкладки, высоты строк после отрисовки) — остаться внизу
  const hasBody = !!view && !!details?.meta
  useEffect(() => {
    const el = scrollRef.current
    const inner = el?.querySelector('.transcript-inner')
    if (!el || !inner) return
    const ro = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight
    })
    ro.observe(el)
    ro.observe(inner)
    return () => ro.disconnect()
  }, [hasBody])

  // переключились на вкладку (скрытая вкладка не размонтируется — прокрутка сохранилась бы) — снова к концу
  useEffect(() => {
    // вернулись на вкладку — туда, где были: в конец, только если и уходили из конца
    const d = api.onDidVisibilityChange((e) => {
      if (!e.isVisible || !focused.current) return
      if (stick.current) return scrollToEnd()
      requestAnimationFrame(() => {
        const el = scrollRef.current
        if (el && lastTop.current !== null) el.scrollTop = lastTop.current
      })
    })
    return () => d.dispose()
  }, [api])

  // открыли вкладку: к совпадению поиска / запросу из ленты, если перешли к нему, иначе — в самый низ
  useEffect(() => {
    if (!view || focused.current) return
    focused.current = true
    const target = params.focusUuid ? view.byUuid[params.focusUuid] : undefined
    const idx = target ? items.findIndex((i) => i.id === target) : -1
    if (idx >= 0) {
      requestAnimationFrame(() => virt.scrollToIndex(idx, { align: 'center' }))
      setFlash(items[idx]!.id)
      setTimeout(() => setFlash(null), 2500)
      // переход разовый: при следующем показе вкладки — снова к концу
      api.updateParameters({ focusUuid: undefined })
    } else {
      stick.current = true
      scrollToEnd()
    }
  }, [view])
  useEffect(() => {
    if (stick.current && items.length) virt.scrollToIndex(items.length - 1, { align: 'end' })
  }, [items.length, feed.version])

  // «Продолжить» (из шапки, меню сессии, панели «Чаты») — курсор в поле ввода, лента к концу
  useEffect(() => {
    if (params.agentId) return
    const take = () => {
      if (!takeComposerFocus(params.key)) return
      stick.current = true
      setFocusSignal((n) => n + 1)
    }
    take()
    const onFocus = (e: Event) => {
      if ((e as CustomEvent<string>).detail === params.key) take()
    }
    window.addEventListener(COMPOSER_FOCUS_EVENT, onFocus)
    return () => window.removeEventListener(COMPOSER_FOCUS_EVENT, onFocus)
  }, [params.key, params.agentId])
  useEffect(() => {
    if (focusSignal && items.length) scrollToEnd()
  }, [focusSignal, !!view])

  const prompts = useMemo(() => items.map((it, i) => ({ it, i })).filter((x) => x.it.kind === 'prompt'), [items])
  const promptTexts = useMemo(() => prompts.map(({ it }) => (it.kind === 'prompt' ? it.text : '')), [prompts])
  const tocPrompts = useMemo(() => prompts.map(({ it }) => (it.kind === 'prompt' ? { id: it.id, text: it.text, ts: it.ts } : { id: it.id, text: '' })), [prompts])
  const findHits = useMemo(() => {
    const q = find?.trim().toLowerCase()
    if (!q || q.length < 2) return []
    const out: number[] = []
    items.forEach((it, i) => {
      const text = it.kind === 'prompt' || it.kind === 'text' || it.kind === 'thinking' || it.kind === 'summary' ? it.text : it.kind === 'tool' ? `${JSON.stringify(it.input)} ${it.result?.text ?? ''}` : it.kind === 'notice' ? it.text : ''
      if (text.toLowerCase().includes(q)) out.push(i)
    })
    return out
  }, [find, items])
  useEffect(() => {
    if (findHits.length) {
      const i = findHits[Math.min(findPos, findHits.length - 1)]!
      virt.scrollToIndex(i, { align: 'center' })
    }
  }, [findHits, findPos])

  const loadFull = async (it: Extract<TranscriptItem, { kind: 'tool' }>) => {
    const call = view?.anchors[it.id]
    const res = view?.anchors[`${it.id}:result`]
    try {
      const [inp, out] = await Promise.all([
        call ? historyCall<{ input?: unknown } | null>('msg.raw', { id: call.msgId }) : null,
        res ? historyCall<{ text?: string } | null>('msg.raw', { id: res.msgId }) : null,
      ])
      setOverrides((o) => ({
        ...o,
        [it.id]: {
          ...(inp?.input !== undefined ? { input: inp.input } : {}),
          ...(out?.text !== undefined && it.result ? { result: { ...it.result, text: out.text, truncated: false } } : {}),
        },
      }))
    } catch (e) {
      notify('error', t('Не удалось прочитать журнал: {error}', { error: (e as Error).message }))
    }
  }

  // «Спросить ИИ о выделенном» в ленте: по умолчанию — в поле ввода под транскриптом (у субагента его нет)
  const [insert, setInsert] = useState<{ text: string; n: number } | undefined>()
  const ask = useSelectionOverlay(
    scrollRef,
    () =>
      scrollRef.current
        ? {
            kind: 'feed',
            el: scrollRef.current,
            title: api.title ?? details?.meta?.title ?? t('Чат'),
            cwd: details?.meta?.cwd ?? undefined,
            here: params.agentId ? undefined : { chatId: chat?.chatId, insert: (text) => setInsert((cur) => ({ text, n: (cur?.n ?? 0) + 1 })) },
          }
        : null,
    api.id,
  )

  const meta = details?.meta
  if (error) return <div className="transcript"><div className="chat-notice error">{error}</div></div>
  if (!view || !meta) return <div className="transcript"><div className="muted pad">{t('Загрузка…')}</div></div>

  const live = !!details?.live
  const canResume = canResumeSession(meta)
  const starredSet = new Set(view.starred ?? [])

  return (
    // относительные ссылки в ответах разрешаются от папки сессии
    <FeedCwd.Provider value={meta.cwd ?? undefined}>
    <div
      className="transcript"
      tabIndex={-1}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.code === 'KeyF') {
          e.preventDefault()
          setFind((f) => f ?? '')
        }
        if (e.key === 'Escape' && find !== null) setFind(null)
      }}
    >
      <div className="transcript-header">
        <div className="transcript-title-row">
          <button className="icon-btn" title={meta.starred ? t('Убрать звезду') : t('Отметить звездой')} onClick={() => void toggleStar(meta)}>
            <i className={`codicon codicon-${meta.starred ? 'star-full' : 'star-empty'}`} />
          </button>
          <h2 className="transcript-title" title={meta.title}>
            {params.agentId ? t('Субагент · {title}', { title: meta.title }) : meta.title}
          </h2>
          {/* «живая» из-за нашего же процесса — когда сессию ведёт эта вкладка, плашка не нужна */}
          {live && !chat && <span className="chip live">{t('идёт сейчас')}</span>}
          {meta.historyOnly && <span className="chip">{t('только запросы')}</span>}
          <div className="spacer" />
          {params.agentId ? (
            <button className="btn" onClick={() => openTranscript({ key: meta.key, title: meta.title })}>
              <i className="codicon codicon-arrow-left" /> {t('К сессии')}
            </button>
          ) : (
            <>
              <button className="btn primary" disabled={!canResume} title={t('Писать дальше в этой же сессии: курсор встанет в поле ввода под историей, модель помнит всю переписку')} onClick={() => void continueSession(meta)}>
                <i className="codicon codicon-comment-discussion" /> {t('Продолжить')}
              </button>
              <button className="btn" disabled={!canResume} title={t('Новая сессия с копией этой истории, исходная не меняется. Чтобы попробовать другой ход или продолжить сессию, которая идёт в другом окне')} onClick={() => forkSession(meta)}>
                <i className="codicon codicon-repo-forked" /> {t('Форк')}
              </button>
              <button className="btn" title={t('Сохранить в Markdown')} onClick={() => void exportMarkdown(meta)}>
                <i className="codicon codicon-markdown" />
              </button>
            </>
          )}
          <button className="icon-btn" title={t('Ещё: продолжить в отдельной вкладке, звезда, название, теги, экспорт, id сессии')} onClick={(e) => showContextMenu(e, sessionMenu(meta))}>
            <i className="codicon codicon-ellipsis" />
          </button>
        </div>
        <div className="transcript-meta muted small">
          <span title={meta.cwd ?? ''}>
            <i className="codicon codicon-folder" /> {projectName(meta.project)}
          </span>
          {meta.branch && (
            <span>
              <i className="codicon codicon-git-branch" /> {meta.branch}
            </span>
          )}
          <span title={`${fullTime(meta.startedAt)} — ${fullTime(meta.updatedAt)}`}>
            <i className="codicon codicon-calendar" /> {fullTime(meta.startedAt)}
          </span>
          {meta.models.length > 0 && (
            <span>
              <i className="codicon codicon-hubot" /> {meta.models.map(modelShort).join(', ')}
            </span>
          )}
          <span>
            {t('запросов {prompts} · инструментов {tools}', { prompts: fmtNum(meta.nPrompts), tools: fmtNum(meta.nTools) })}
            {meta.nSubagents ? ` · ${t('субагентов {n}', { n: meta.nSubagents })}` : ''}
            {meta.nErrors ? ` · ${t('ошибок {n}', { n: meta.nErrors })}` : ''}
          </span>
          {meta.tokensOut > 0 && (
            <span
              title={t('Вход {input}, кеш чтение {cacheRead}, кеш запись {cacheWrite}, выход {output}', {
                input: fmtNum(meta.tokensIn),
                cacheRead: fmtNum(meta.tokensCacheRead),
                cacheWrite: fmtNum(meta.tokensCacheWrite),
                output: fmtNum(meta.tokensOut),
              })}
            >
              {t('токены: {input} → {output}', { input: fmtTokens(meta.tokensIn + meta.tokensCacheRead + meta.tokensCacheWrite), output: fmtTokens(meta.tokensOut) })}
            </span>
          )}
          {meta.costUsd != null && <span title={t('По тарифам API')}>${meta.costUsd.toFixed(2)}</span>}
          {meta.prUrl && (
            <button className="link-inline" onClick={() => void invoke('shell.openExternal', { url: meta.prUrl! })}>
              <i className="codicon codicon-git-pull-request" /> PR
            </button>
          )}
          {meta.planPath && (
            <button className="link-inline" onClick={() => openEditor('file', { path: meta.planPath! })}>
              <i className="codicon codicon-list-ordered" /> {t('план')}
            </button>
          )}
          {meta.tags.map((tag) => (
            <span key={tag} className="chip">
              {tag}
            </span>
          ))}
        </div>
        {!params.agentId && (
          <SubagentsRow
            rows={details!.subagents}
            liveAgents={agentData?.agents.filter((a) => a.sessionId === meta.nativeId) ?? []}
            chatSubagents={feed.chat ? [...feed.chat.builder.subagents.values()] : []}
            onOpen={(agentId) => openTranscript({ key: meta.key, agentId })}
          />
        )}
        {find !== null && (
          <div className="find-bar">
            <i className="codicon codicon-search" />
            <input
              className="input"
              autoFocus
              placeholder={t('Найти в транскрипте')}
              value={find}
              onChange={(e) => {
                setFind(e.target.value)
                setFindPos(0)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && findHits.length) setFindPos((p) => (e.shiftKey ? (p - 1 + findHits.length) % findHits.length : (p + 1) % findHits.length))
              }}
            />
            <span className="muted small">{findHits.length ? t('{n} из {total}', { n: Math.min(findPos, findHits.length - 1) + 1, total: findHits.length }) : find.trim().length > 1 ? t('нет совпадений') : ''}</span>
            <button className="icon-btn" title={t('Закрыть (Esc)')} onClick={() => setFind(null)}>
              <i className="codicon codicon-close" />
            </button>
          </div>
        )}
      </div>

      <div className="transcript-body">
        <ToEndButton
          show={awayFromEnd}
          onClick={() => {
            stick.current = true
            scrollingToEnd.current = true
            setAwayFromEnd(false)
            scrollToEnd()
          }}
        />
        {chat && feed.chat && hasHourCache(chat.provider) && (
          <CacheTimer activeAt={feed.chat.activeAt} running={feed.running} tokens={feed.chat.builder.context?.usedTokens} />
        )}
        <PromptToc
          prompts={tocPrompts}
          onJump={(k) => {
            stick.current = false
            virt.scrollToIndex(prompts[k]!.i, { align: 'start' })
          }}
        />
        <div
          className="transcript-scroll"
          ref={scrollRef}
          onScroll={(e) => {
            const el = e.currentTarget
            // скрытая вкладка (высота 0) прокрутку не меняет — иначе потеряли бы место
            if (!el.clientHeight) return
            lastTop.current = el.scrollTop
            const fromEnd = el.scrollHeight - el.scrollTop - el.clientHeight
            // едем в конец (кнопка, открытие): промежуточные кадры флажков не трогают
            if (scrollingToEnd.current) {
              if (fromEnd < 120) scrollingToEnd.current = false
              return
            }
            // внизу — держаться низа (новые сообщения, перенос строк при смене ширины); прокрутили вверх — не дёргать
            stick.current = fromEnd < 120
            setAwayFromEnd(fromEnd > 300)
          }}
          onMouseUp={ask.onMouseUp}
          onKeyUp={ask.onKeyUp}
          onContextMenu={ask.onContextMenu}
        >
          {items.length === 0 && <div className="muted pad">{t('В индексе нет сообщений этой сессии.')}</div>}
          <div className="transcript-inner" style={{ height: virt.getTotalSize() }}>
            {virt.getVirtualItems().map((v) => {
              const it = items[v.index]!
              if (v.index >= nView) {
                // ответ подключённого чата: карточки разрешений и вопросов — живые
                const b = feed.chat?.builder
                return (
                  <div key={v.key} data-index={v.index} ref={virt.measureElement} className="transcript-row" style={{ transform: `translateY(${v.start}px)` }}>
                    {it.kind === 'interaction' ? (
                      <InteractionCard chatId={chat!.chatId} it={it} />
                    ) : (
                      <ItemView item={it} childItems={(id) => b?.children.get(id)} subagent={(id) => b?.subagents.get(id)} />
                    )}
                  </div>
                )
              }
              const anchor = view.anchors[it.id]
              const hitFind = findHits.length > 0 && findHits[Math.min(findPos, findHits.length - 1)] === v.index
              const truncated = it.kind === 'tool' && !overrides[it.id] && (anchor?.truncated || view.anchors[`${it.id}:result`]?.truncated)
              return (
                <div
                  key={v.key}
                  data-index={v.index}
                  ref={virt.measureElement}
                  className={`transcript-row${flash === it.id || hitFind ? ' flash' : ''}`}
                  style={{ transform: `translateY(${v.start}px)` }}
                >
                  {it.kind === 'prompt' && anchor && (
                    <div className="row-actions">
                      <span className="muted small">{shortTime(it.ts)}</span>
                      {anchor && starredSet.has(`${anchor.uuid}:${anchor.block}`) && <i className="codicon codicon-star-full starred" />}
                      <button className="icon-btn" title={t('Копировать запрос')} onClick={() => void navigator.clipboard.writeText(it.text)}>
                        <i className="codicon codicon-copy" />
                      </button>
                      <button className="icon-btn" title={t('Повторить в новом чате')} onClick={() => retryInNewChat(it.text, meta.cwd)}>
                        <i className="codicon codicon-debug-restart" />
                      </button>
                      {canResume && !params.agentId && anchor.kind === 'prompt' && (
                        <button className="icon-btn" title={t('Форк отсюда: новая сессия с историей до этого запроса')} onClick={() => forkSession(meta, anchor.parent ?? null, it.text)}>
                          <i className="codicon codicon-repo-forked" />
                        </button>
                      )}
                      {canResume && !params.agentId && anchor.kind === 'prompt' && meta.source === 'claude' && (
                        // откат файлов: через подключённый чат, а без него — временной сессией движка
                        <RewindButton
                          run={() => {
                            const fork = () => {
                              forkSession(meta, anchor.parent ?? null, it.text)
                              return true
                            }
                            return chat
                              ? rewindToPrompt({ chatId: chat.chatId, cwd: chat.cwd, messageId: anchor.uuid, text: it.text, fork, live })
                              : rewindInSession(meta, { messageId: anchor.uuid, text: it.text, fork, live })
                          }}
                        />
                      )}
                      <button
                        className="icon-btn"
                        title={t('Звезда на запросе')}
                        onClick={async () => {
                          await historyCall('user.starMsg', { key: meta.key, uuid: anchor.uuid, block: anchor.block, starred: !starredSet.has(`${anchor.uuid}:${anchor.block}`) })
                          void load()
                        }}
                      >
                        <i className="codicon codicon-star-empty" />
                      </button>
                    </div>
                  )}
                  <ItemView
                    item={it}
                    subagent={subagent}
                    actions={(() => {
                      // значки в шапке карточки инструмента, а не строки под каждой
                      const sub = it.kind === 'tool' && it.toolKind === 'agent' ? details?.subagents.find((x) => x.toolUseId === it.id) : undefined
                      if (!truncated && !sub?.hasTranscript) return undefined
                      return (
                        <>
                          {sub?.hasTranscript && (
                            <button className="icon-btn" title={t('Открыть транскрипт субагента')} onClick={() => openTranscript({ key: meta.key, agentId: sub.agentId })}>
                              <i className="codicon codicon-go-to-file" />
                            </button>
                          )}
                          {truncated && (
                            <button
                              className="icon-btn"
                              title={t('Показать полностью (из журнала): в индексе ввод и вывод сокращены')}
                              onClick={() => void loadFull(it as Extract<TranscriptItem, { kind: 'tool' }>)}
                            >
                              <i className="codicon codicon-unfold" />
                            </button>
                          )}
                        </>
                      )
                    })()}
                  />
                </div>
              )
            })}
          </div>
          {feed.running && (
            <div className="chat-working muted small transcript-working">
              <Critter mode={feed.chat?.builder.state === 'requires_action' ? 'idle' : 'run'} />{' '}
              {feed.chat?.builder.state === 'requires_action' ? t('Ждёт вашего ответа') : t('Агент работает…')}
            </div>
          )}
          {ask.button}
        </div>
      </div>
      {!params.agentId && (
        <TranscriptComposer
          meta={meta}
          params={{ ...params, chat }}
          api={api}
          view={view}
          live={live}
          feed={feed}
          history={promptTexts}
          focusSignal={focusSignal}
          insertSignal={insert}
          onAttach={setChat}
          onSending={() => {
            stick.current = true
            if (items.length) virt.scrollToIndex(items.length - 1, { align: 'end' })
          }}
        />
      )}
    </div>
    </FeedCwd.Provider>
  )
}

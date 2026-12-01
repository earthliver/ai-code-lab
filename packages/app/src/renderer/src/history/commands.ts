import type { IndexProgress, SearchResult } from '@efpat/shared/history'
import { locale, t } from '@efpat/shared/i18n'
import { registerCommands } from '../commands/registry'
import { registerQuickProvider, type QuickItem } from '../workbench/quickStore'
import { useStatus } from '../state/status'
import { notify } from '../state/notify'
import { historyCall, useHistory } from './client'
import { openSearch, openTranscript } from './actions'
import { KIND_LABEL, projectName, shortTime } from './format'
import { formatKey } from '../commands/keybindings'

export function registerHistoryCommands(): () => void {
  const off = registerCommands([
    {
      id: 'search.open',
      title: t('Поиск по истории запросов'),
      category: t('История'),
      icon: 'search',
      // выделенный текст — сразу в строку поиска
      run: () => openSearch(window.getSelection()?.toString().trim().slice(0, 200) ?? ''),
    },
    {
      id: 'history.reindex',
      title: t('Переиндексировать историю Claude Code'),
      category: t('История'),
      run: async () => {
        notify('info', t('Индекс пересобирается в фоне — поиск работает по старому, пока идёт проход'))
        await historyCall('reindex')
      },
    },
  ])

  // «#» в Quick Open — быстрый поиск по истории (первые совпадения, Enter — открыть транскрипт)
  registerQuickProvider({
    prefix: '#',
    title: t('История'),
    placeholder: t('Поиск по истории запросов (полный поиск — {key})', { key: formatKey('mod+shift+f') }),
    ownFilter: true,
    items: async (query): Promise<QuickItem[]> => {
      const q = query.trim()
      if (q.length < 2) return [{ id: 'hint', label: t('Введите хотя бы 2 символа'), run: () => undefined }]
      const r = await historyCall<SearchResult>('search', { query: q, limit: 20, hitsPerSession: 1 })
      const items: QuickItem[] = r.groups.map((g) => {
        const h = g.hits[0]
        return {
          id: `${g.session.key}:${h?.id ?? 0}`,
          label: g.session.title,
          description: `${projectName(g.session.project)} · ${shortTime(g.session.updatedAt)}`,
          detail: h ? `${KIND_LABEL[h.kind] ?? h.kind}: ${h.snippet.text.slice(0, 160)}` : undefined,
          icon: g.session.historyOnly ? 'history' : 'comment-discussion',
          run: () => openTranscript({ key: g.session.key, focusUuid: h?.uuid, agentId: h?.agentId || undefined, title: g.session.title }),
        }
      })
      items.push({ id: 'full', label: t('Открыть полный поиск: {q}', { q }), icon: 'search', run: () => openSearch(q) })
      return items
    },
  })

  // ход индексации — в строке состояния (пока идёт)
  const status = useStatus.getState()
  const show = (p: IndexProgress | null) => {
    if (!p || p.phase === 'idle' || p.phase === 'update') {
      status.removeItem('history.index')
      return
    }
    status.setItem({
      id: 'history.index',
      alignment: 'left',
      priority: 50,
      icon: 'loading codicon-modifier-spin',
      text: p.phase === 'quick' ? t('История: список сессий…') : t('История: {done}/{total}', { done: p.filesDone, total: p.filesTotal }),
      tooltip: t('Индексация журналов Claude Code: {done} из {total} файлов, {msgs} сообщений', { done: p.filesDone, total: p.filesTotal, msgs: p.msgs.toLocaleString(locale()) }),
      command: 'workbench.view.history',
    })
  }
  const unsub = useHistory.subscribe((s, prev) => {
    if (s.progress !== prev.progress) show(s.progress)
  })
  return () => {
    off()
    unsub()
  }
}

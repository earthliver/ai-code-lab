import { useEffect, useMemo, useRef, useState, type CSSProperties, type FunctionComponent } from 'react'
import {
  DockviewReact,
  type DockviewApi,
  type DockviewReadyEvent,
  type IDockviewHeaderActionsProps,
  type IDockviewPanelHeaderProps,
  type IDockviewPanelProps,
  type IWatermarkPanelProps,
} from 'dockview-react'
import { t } from '@efpat/shared/i18n'
import { closeEditor, editorTypes, getEditorType, isPinned, openEditor, pinEditor, setDockApi, setPinned, useEditorState, type EditorProps, type PanelMeta } from './registry'
import type { ModuleId } from '../modules/types'
import { executeCommand } from '../commands/registry'
import { formatKey, keybindingFor } from '../commands/keybindings'
import { ErrorBoundary } from '../workbench/ErrorBoundary'
import { useQuickInput } from '../workbench/quickStore'
import { useApp } from '../state/app'
import { attentionOf, useChatAttention } from '../chat/attention'
import { AttnBadge } from '../chat/AttnBadge'
import { useModuleOn } from '../modules/registry'
import { ModuleOff } from '../modules/ModuleOff'
import { getChat, markSeen } from '../chat/store'
import { isGroupHead, tabGroupMenu, tabGroupOf, toggleTabGroup } from './tabGroups'

const THEME = { name: 'efpat', className: 'dockview-theme-efpat' }

function EditorTab(props: IDockviewPanelHeaderProps) {
  // параметры приходят в props при каждом updateParameters (dockview обновляет вкладку сам)
  const params = props.params as PanelMeta
  const [title, setTitle] = useState(props.api.title ?? '')
  const dirty = useEditorState((s) => !!s.dirty[props.api.id])
  useEffect(() => {
    setTitle(props.api.title ?? '')
    const a = props.api.onDidTitleChange((e) => setTitle(e.title))
    return () => a.dispose()
  }, [props.api])
  const def = getEditorType(params.__type)
  const panel = props.containerApi.getPanel(props.api.id)
  const chatId = def?.chatOf?.(params)
  // тип вкладки не меняется у одной вкладки — хук вызывается всегда или никогда
  const ownAttn = def?.attention ? def.attention.use(params) : null
  const attn = useChatAttention(chatId) ?? ownAttn ?? null
  // ошибку или ответ на виду (вкладка открыта, окно в фокусе) пользователь уже видит — значок по ним гаснет
  const inView = () => props.api.isVisible && document.hasFocus()
  // у отметок раздела «Агенты» ключа нет: их снимает сама вкладка
  const seenKind = attn?.kind === 'error' || attn?.kind === 'done' ? attn.kind : undefined
  const seenKey = seenKind ? (attn as { key?: string }).key : undefined
  useEffect(() => {
    if (!chatId || !seenKind || !seenKey) return
    const check = () => {
      if (inView()) markSeen(chatId, seenKind, seenKey)
    }
    check()
    const d = props.api.onDidVisibilityChange(check)
    window.addEventListener('focus', check)
    return () => {
      d.dispose()
      window.removeEventListener('focus', check)
    }
  }, [chatId, seenKind, seenKey, props.api])
  const shown = attn && !(seenKind && inView()) ? attn : null
  const tip = def?.tooltip?.(params) ?? title
  // группа вкладок: ярлык — на первой вкладке группы; порядок вкладок меняется без новых params — перерисовка по раскладке
  const tg = params.__tabGroup
  const [, relayout] = useState(0)
  useEffect(() => {
    const d = props.containerApi.onDidLayoutChange(() => relayout((n) => n + 1))
    return () => d.dispose()
  }, [props.containerApi])
  const head = !!tg && !!panel && isGroupHead(panel)
  // свёрнутая группа раскрывается, когда её вкладку делают активной (Ctrl+Tab, список вкладок) или когда вкладка
  // ПОСЛЕ сворачивания начала требовать внимания. Свернуть можно всегда: если других вкладок нет, редактор продолжает
  // показывать активную, а на полосе остаётся ярлык
  useEffect(() => {
    const d = props.api.onDidActiveChange((e) => {
      if (e.isActive && panel && tabGroupOf(panel)?.collapsed) toggleTabGroup(panel, false)
    })
    return () => d.dispose()
  }, [panel, props.api])
  // «ответил, не прочитано» группу не раскрывает — раскрывают только просьбы и ошибки
  const asks = !!shown && shown.kind !== 'done'
  const shownBefore = useRef(asks)
  useEffect(() => {
    const appeared = asks && !shownBefore.current
    shownBefore.current = asks
    if (appeared && tg?.collapsed && panel) toggleTabGroup(panel, false)
  }, [tg?.collapsed, asks, panel])
  // цвет из сохранённой раскладки — только номер токена 1–8
  const tgColor = tg && Number.isInteger(tg.color) && tg.color >= 1 && tg.color <= 8 ? tg.color : 1
  const chipRef = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    // щелчок по ярлыку не должен делать вкладку активной (dockview слушает нажатие на самой вкладке)
    const el = chipRef.current
    if (!el) return
    const stop = (e: Event) => e.stopPropagation()
    el.addEventListener('pointerdown', stop)
    el.addEventListener('mousedown', stop)
    return () => {
      el.removeEventListener('pointerdown', stop)
      el.removeEventListener('mousedown', stop)
    }
  }, [head])
  const tgClass = tg ? ` tg${head ? ' tg-head' : ''}${tg.collapsed ? (head ? ' tg-collapsed' : ' tg-hidden') : ''}` : ''
  return (
    <div
      className={`ed-tab${params.__preview ? ' preview' : ''}${params.__pinned ? ' pinned' : ''}${dirty ? ' dirty' : ''}${tgClass}`}
      style={tg ? ({ '--tg': `var(--c-graph-${tgColor})` } as CSSProperties) : undefined}
      title={shown ? (shown.kind === 'done' ? `${tip}\n\n${shown.text}` : `${tip}\n\n${t('Требуется ваше внимание')}: ${shown.text}`) : tip}
      onMouseDown={(e) => {
        if (e.button === 1) {
          e.preventDefault()
          void closeEditor(panel)
        }
      }}
      onDoubleClick={() => panel && pinEditor(panel)}
    >
      {head && tg && (
        <span
          ref={chipRef}
          className={`tg-chip${tg.name ? '' : ' empty'}`}
          role="button"
          title={tg.collapsed ? t('Развернуть группу вкладок') : t('Свернуть группу вкладок')}
          onClick={(e) => {
            e.stopPropagation()
            if (panel) toggleTabGroup(panel)
          }}
        >
          {tg.name.slice(0, 60) || '\u00a0'}
        </span>
      )}
      {def?.tabIcon?.(params) ?? <i className={`codicon codicon-${def?.icon(params) ?? 'file'}`} style={{ color: def?.iconColor?.(params) }} />}
      <span className="ed-tab-title">{title}</span>
      {shown && <AttnBadge kind={shown.kind} />}
      <span
        className="ed-tab-close"
        role="button"
        aria-label={t('Закрыть')}
        onClick={(e) => {
          e.stopPropagation()
          void closeEditor(panel)
        }}
      >
        <i className={`codicon codicon-${dirty ? 'circle-filled' : 'close'}`} />
      </span>
    </div>
  )
}

/** Список вкладок группы (встроенный список dockview выключен — disableTabsOverflowList): выбор делает вкладку активной. */
function pickGroupTab(props: IDockviewHeaderActionsProps): void {
  const dirty = useEditorState.getState().dirty
  useQuickInput.getState().showPick({
    placeholder: t('Вкладки группы ({n}) — введите часть названия', { n: props.panels.length }),
    activeId: props.activePanel?.id,
    items: props.panels.map((p) => {
      const params = (p.params ?? {}) as PanelMeta
      const def = getEditorType(params.__type)
      const title = p.title ?? p.id
      const tip = def?.tooltip?.(params)
      const chatId = def?.chatOf?.(params)
      const attn = chatId ? attentionOf(getChat(chatId)) : (def?.attention?.now(params) ?? null)
      return {
        id: p.id,
        label: `${dirty[p.id] ? '● ' : ''}${attn ? (attn.kind === 'done' ? '✓ ' : '! ') : ''}${title}`,
        description: tip && tip !== title ? tip : undefined,
        icon: def?.icon(params) ?? 'file',
        run: () => p.api.setActive(),
      }
    }),
  })
}

function GroupActions(props: IDockviewHeaderActionsProps) {
  if (!props.activePanel) return null
  return (
    <div className="ed-group-actions">
      {props.panels.length > 1 && (
        <button className="icon-btn" title={t('Все вкладки группы ({n})', { n: props.panels.length })} onClick={() => pickGroupTab(props)}>
          <i className="codicon codicon-list-flat" />
        </button>
      )}
      <button
        className="icon-btn"
        title={t('Разделить редактор вправо ({key})', { key: formatKey('mod+\\') })}
        onClick={() => {
          props.api.setActive?.()
          void executeCommand('editor.splitRight')
        }}
      >
        <i className="codicon codicon-split-horizontal" />
      </button>
      <button className="icon-btn" title={t('Закрыть все вкладки группы')} onClick={() => void executeCommand('editor.closeGroup', props.group.id)}>
        <i className="codicon codicon-close-all" />
      </button>
    </div>
  )
}

function Watermark(_props: IWatermarkPanelProps) {
  const settings = useApp((s) => s.settings)
  const user = settings?.keybindings ?? []
  const rows: [string, string][] = [
    [t('Все команды'), 'workbench.showCommands'],
    [t('Перейти к файлу'), 'workbench.quickOpen'],
    [t('Поиск по истории'), 'search.open'],
    [t('Новый чат'), 'chat.new'],
    [t('Открыть папку'), 'workspace.openFolder'],
  ]
  return (
    <div className="watermark">
      <div className="watermark-logo" />
      <dl>
        {rows.map(([label, cmd]) => {
          const key = keybindingFor(cmd, user)
          return (
            <div key={cmd} className="watermark-row">
              <dt>{label}</dt>
              <dd>{key ? formatKey(key) : ''}</dd>
            </div>
          )
        })}
      </dl>
    </div>
  )
}

/** Вкладка модуля: модуль выключен — заглушка с «Включить» (раскладка с этой вкладкой восстанавливается как есть). */
function ModuleTab({ module, Comp, p, name }: { module: ModuleId; Comp: FunctionComponent<EditorProps<any>>; p: IDockviewPanelProps; name: string }) {
  const on = useModuleOn(module)
  if (!on) return <ModuleOff module={module} />
  return (
    <ErrorBoundary name={name}>
      <Comp params={p.params} panelId={p.api.id} api={p.api} />
    </ErrorBoundary>
  )
}

export interface EditorAreaProps {
  onReady: (api: DockviewApi) => void
}

export function EditorArea({ onReady }: EditorAreaProps) {
  const components = useMemo(() => {
    const out: Record<string, FunctionComponent<IDockviewPanelProps>> = {}
    for (const def of editorTypes()) {
      const Comp = def.component
      out[def.id] = def.module
        ? (p: IDockviewPanelProps) => <ModuleTab module={def.module!} Comp={Comp} p={p} name={p.api.title ?? def.id} />
        : (p: IDockviewPanelProps) => (
            <ErrorBoundary name={p.api.title ?? def.id}>
              <Comp params={p.params} panelId={p.api.id} api={p.api} />
            </ErrorBoundary>
          )
    }
    return out
  }, [])

  const onDockReady = (e: DockviewReadyEvent) => {
    setDockApi(e.api)
    // любая правка в редакторе закрепляет вкладку-превью
    e.api.onDidAddPanel((panel) => {
      const unsub = useEditorState.subscribe((s) => {
        if (s.dirty[panel.id]) {
          pinEditor(panel)
          unsub()
        }
      })
    })
    e.api.onDidRemovePanel((panel) => {
      useEditorState.getState().setDirty(panel.id, false)
      const meta = panel.params as PanelMeta | undefined
      if (meta?.__type) getEditorType(meta.__type)?.onClose?.(panel.params as never)
    })
    onReady(e.api)
  }

  return (
    <DockviewReact
      className="editor-area"
      theme={THEME}
      components={components}
      defaultTabComponent={EditorTab}
      rightHeaderActionsComponent={GroupActions}
      watermarkComponent={Watermark}
      onReady={onDockReady}
      disableFloatingGroups
      disableTabsOverflowList
      singleTabMode="default"
      getTabContextMenuItems={({ panel, group, api }) => [
        { label: t('Закрыть'), action: () => void closeEditor(panel) },
        // прикреплённые вкладки массовое закрытие не трогает (как в Chrome)
        {
          label: t('Закрыть другие'),
          action: async () => {
            for (const p of group.panels.filter((x) => x !== panel && !isPinned(x))) if (!(await closeEditor(p))) return
          },
        },
        {
          label: t('Закрыть справа'),
          action: async () => {
            const idx = group.panels.indexOf(panel)
            for (const p of group.panels.slice(idx + 1).filter((x) => !isPinned(x))) if (!(await closeEditor(p))) return
          },
        },
        {
          label: t('Закрыть все'),
          action: async () => {
            for (const p of group.panels.filter((x) => !isPinned(x))) if (!(await closeEditor(p))) return
          },
        },
        'separator',
        ...(isPinned(panel) ? [] : [...tabGroupMenu(panel), 'separator' as const]),
        isPinned(panel)
          ? { label: t('Открепить вкладку'), action: () => setPinned(panel, false) }
          : { label: t('Прикрепить вкладку'), action: () => setPinned(panel, true) },
        // превью → постоянная (Keep Open в VS Code); «Закрепить» путалось с соседним «Прикрепить» (узкая вкладка, как в Chrome)
        { label: t('Оставить открытой'), action: () => pinEditor(panel) },
        {
          label: t('Разделить вправо'),
          action: () => {
            const params = panel.params as PanelMeta & Record<string, unknown>
            const { __type, __preview: _p, ...rest } = params
            api.addPanel({
              id: `${panel.id}#${Date.now()}`,
              component: __type,
              params: { ...rest, __type },
              title: panel.title,
              position: { referenceGroup: group, direction: 'right' },
            })
          },
        },
        { label: t('Развернуть группу'), action: () => api.maximizeGroup(panel) },
      ]}
    />
  )
}

export { openEditor }

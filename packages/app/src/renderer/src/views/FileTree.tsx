import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { create } from 'zustand'
import type { DirEntryInfo } from '@efpat/shared'
import { t } from '@efpat/shared/i18n'
import { invoke } from '../ipc'
import { notify } from '../state/notify'
import { onFsChanged } from '../files/fsEvents'
import { fileIcon } from '../files/fileKinds'
import { basename, dirname, isInside, joinPath, relativePath, samePath, visibleName } from '../files/paths'
import { closeEditor, getDockApi, openEditor } from '../editors/registry'
import { showContextMenu, type MenuEntry } from '../workbench/ContextMenu'
import { repoOfPath } from '../git/store'
import { openHistory } from '../git/actions'
import { confirm } from '../workbench/Dialogs'
import { newTerminal } from '../terminal/commands'
import { isMac } from '../platform'
import { formatKey, isModKey } from '../commands/keybindings'

type Children = DirEntryInfo[] | 'loading' | { error: string }

interface Editing {
  kind: 'new-file' | 'new-dir' | 'rename'
  /** папка, в которой создаём, или путь переименовываемого */
  path: string
}

interface TreeState {
  expanded: Record<string, boolean>
  children: Record<string, Children>
  selected: string | null
  /** путь, к которому дерево должно прокрутиться, как только его строка появится (revealInTree) */
  reveal: string | null
  editing: Editing | null
  setExpanded: (path: string, v: boolean) => void
  setChildren: (dir: string, c: Children) => void
  invalidate: (dir: string) => void
  select: (p: string | null) => void
  edit: (e: Editing | null) => void
  collapseAll: () => void
}

const k = (p: string) => p.toLowerCase()
/** точное написание путей папок (ключи хранилища — в нижнем регистре) */
const exact = new Map<string, string>()
const exactPath = (key: string) => exact.get(key) ?? key

export const useTree = create<TreeState>((set) => ({
  expanded: {},
  children: {},
  selected: null,
  reveal: null,
  editing: null,
  setExpanded: (path, v) => {
    exact.set(k(path), path)
    set((s) => ({ expanded: { ...s.expanded, [k(path)]: v } }))
  },
  setChildren: (dir, c) => set((s) => ({ children: { ...s.children, [k(dir)]: c } })),
  invalidate: (dir) =>
    set((s) => {
      const children = { ...s.children }
      delete children[k(dir)]
      return { children }
    }),
  select: (selected) => set({ selected }),
  edit: (editing) => set({ editing }),
  collapseAll: () => set({ expanded: {} }),
}))

async function loadChildren(dir: string, root: string): Promise<void> {
  exact.set(k(dir), dir)
  const st = useTree.getState()
  st.setChildren(dir, 'loading')
  try {
    st.setChildren(dir, await invoke('fs.listDir', { path: dir, root }))
  } catch (e) {
    st.setChildren(dir, { error: (e as Error).message })
  }
}

interface Row {
  path: string
  name: string
  kind: 'file' | 'dir' | 'symlink' | 'edit' | 'loading' | 'error'
  depth: number
  root: string
  isRoot?: boolean
  error?: string
}

function buildRows(roots: string[], showRoots: boolean): Row[] {
  const { expanded, children, editing } = useTree.getState()
  const rows: Row[] = []
  const walk = (dir: string, root: string, depth: number) => {
    const c = children[k(dir)]
    if (editing && editing.kind !== 'rename' && samePath(editing.path, dir)) rows.push({ path: dir, name: '', kind: 'edit', depth, root })
    if (!c || c === 'loading') {
      rows.push({ path: dir + '#loading', name: t('Загрузка…'), kind: 'loading', depth, root })
      return
    }
    if ('error' in c) {
      rows.push({ path: dir + '#error', name: c.error, kind: 'error', depth, root })
      return
    }
    for (const e of c) {
      rows.push({ path: e.path, name: e.name, kind: e.kind, depth, root })
      if (e.kind === 'dir' && expanded[k(e.path)]) walk(e.path, root, depth + 1)
    }
  }
  for (const root of roots) {
    if (showRoots) {
      rows.push({ path: root, name: basename(root), kind: 'dir', depth: 0, root, isRoot: true })
      if (expanded[k(root)] !== false) walk(root, root, 1)
    } else walk(root, root, 0)
  }
  return rows
}

// --- действия ---

/**
 * Показать файл или папку в дереве: раскрыть папки над ним, выделить и прокрутить к нему (содержимое папок
 * догружается, поэтому прокрутка — когда строка появится). Вне папок рабочей области — false, дерево не трогаем.
 */
export function revealInTree(path: string, roots: string[]): boolean {
  const root = roots.find((r) => isInside(r, path))
  if (!root) return false
  const st = useTree.getState()
  st.setExpanded(root, true)
  let dir = root
  const parts = relativePath(root, path).split(/[\\/]/).filter(Boolean)
  for (const seg of parts.slice(0, -1)) {
    dir = joinPath(dir, seg)
    st.setExpanded(dir, true)
  }
  useTree.setState({ selected: path, reveal: path })
  return true
}

export async function createIn(dir: string, kind: 'new-file' | 'new-dir'): Promise<void> {
  const st = useTree.getState()
  st.setExpanded(dir, true)
  st.edit({ kind, path: dir })
}

async function commitEdit(name: string): Promise<void> {
  const st = useTree.getState()
  const ed = st.editing
  st.edit(null)
  const trimmed = name.trim()
  if (!ed || !trimmed) return
  if (/[<>:"|?*]/.test(trimmed)) {
    notify('error', t('Недопустимые символы в имени «{name}»', { name: trimmed }))
    return
  }
  try {
    if (ed.kind === 'rename') {
      const to = joinPath(dirname(ed.path), trimmed)
      if (samePath(to, ed.path) && to === ed.path) return
      await invoke('fs.rename', { from: ed.path, to })
      // открытые вкладки старого файла закрываем: путь сменился
      for (const p of getDockApi()?.panels ?? []) {
        const params = p.params as { path?: string } | undefined
        if (params?.path && (samePath(params.path, ed.path) || isInside(ed.path, params.path))) await closeEditor(p)
      }
      st.select(to)
    } else {
      const target = joinPath(ed.path, trimmed)
      await invoke('fs.create', { path: target, kind: ed.kind === 'new-dir' ? 'dir' : 'file' })
      st.select(target)
      if (ed.kind === 'new-file') openEditor('file', { path: target })
    }
  } catch (e) {
    notify('error', (e as Error).message)
  }
}

export async function trashPath(path: string): Promise<void> {
  const answer = await confirm(
    t('Удаление'),
    t('Переместить «{name}» в Корзину?', { name: basename(path) }),
    [
      { id: 'yes', label: t('В Корзину'), primary: true },
      { id: 'cancel', label: t('Отмена') },
    ],
    'cancel',
    t('Восстановить можно из Корзины Windows.'),
  )
  if (answer !== 'yes') return
  try {
    for (const p of getDockApi()?.panels ?? []) {
      const params = p.params as { path?: string } | undefined
      if (params?.path && (samePath(params.path, path) || isInside(path, params.path))) await closeEditor(p, false)
    }
    await invoke('fs.trash', { path })
  } catch (e) {
    notify('error', (e as Error).message)
  }
}

function menuFor(row: Row): MenuEntry[] {
  const isDir = row.kind === 'dir'
  const dir = isDir ? row.path : dirname(row.path)
  const rel = row.path.slice(row.root.length).replace(/^[\\/]/, '')
  const items: MenuEntry[] = [
    { label: t('Новый файл…'), run: () => void createIn(dir, 'new-file') },
    { label: t('Новая папка…'), run: () => void createIn(dir, 'new-dir') },
    { separator: true },
  ]
  if (!isDir) {
    items.push(
      { label: t('Открыть'), run: () => openEditor('file', { path: row.path }) },
      { label: t('Открыть сбоку'), keybinding: formatKey('mod+enter'), run: () => openEditor('file', { path: row.path }, { side: true }) },
      { label: t('Открыть во внешней программе'), run: () => void invoke('fs.openExternal', { path: row.path, trusted: true }) },
      { separator: true },
    )
    const repo = repoOfPath(row.path)
    if (repo)
      items.push({ label: t('История файла (Git)'), run: () => openHistory(repo.root, row.path.slice(repo.root.length + 1).replace(/\\/g, '/')) }, { separator: true })
  }
  items.push(
    { label: isMac() ? t('Показать в Finder') : t('Показать в Проводнике Windows'), run: () => void invoke('shell.showItemInFolder', { path: row.path }) },
    { label: t('Открыть терминал здесь'), run: () => newTerminal(dir) },
    { label: isMac() ? t('Открыть Терминал macOS здесь') : t('Открыть Windows Terminal здесь'), run: () => void invoke('shell.openTerminal', { cwd: dir }) },
    { separator: true },
    { label: t('Копировать путь'), run: () => void navigator.clipboard.writeText(row.path) },
    { label: t('Копировать относительный путь'), run: () => void navigator.clipboard.writeText(rel || basename(row.path)) },
  )
  if (!row.isRoot) {
    items.push(
      { separator: true },
      { label: t('Переименовать…'), keybinding: 'F2', run: () => useTree.getState().edit({ kind: 'rename', path: row.path }) },
      { label: t('Удалить'), keybinding: 'Delete', run: () => void trashPath(row.path) },
    )
  }
  return items
}

function EditInput({ initial, onDone }: { initial: string; onDone: (v: string | null) => void }) {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.focus()
    const dot = initial.lastIndexOf('.')
    el.setSelectionRange(0, dot > 0 ? dot : initial.length)
  }, [initial])
  return (
    <input
      ref={ref}
      className="input tree-input"
      defaultValue={initial}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') onDone((e.target as HTMLInputElement).value)
        if (e.key === 'Escape') onDone(null)
      }}
      onBlur={(e) => onDone(e.target.value)}
    />
  )
}

export function FileTree({ roots, showRoots }: { roots: string[]; showRoots: boolean }) {
  const state = useTree()
  const scrollRef = useRef<HTMLDivElement>(null)
  const rows = useMemo(() => buildRows(roots, showRoots), [roots, showRoots, state.expanded, state.children, state.editing])

  // догружаем содержимое раскрытых папок
  useEffect(() => {
    const need: { dir: string; root: string }[] = []
    for (const root of roots) {
      if (!state.children[k(root)]) need.push({ dir: root, root })
    }
    for (const [dirKey, open] of Object.entries(state.expanded)) {
      if (!open || state.children[dirKey]) continue
      const root = roots.find((r) => isInside(r, dirKey))
      if (root) need.push({ dir: exactPath(dirKey), root })
    }
    for (const n of need) void loadChildren(n.dir, n.root)
  }, [roots, state.expanded, state.children, rows])

  // изменения на диске: перечитать родительские папки
  useEffect(
    () =>
      onFsChanged((paths) => {
        const st = useTree.getState()
        const dirs = new Set<string>()
        for (const p of paths) {
          dirs.add(k(dirname(p)))
          dirs.add(k(p))
        }
        for (const d of dirs) if (st.children[d]) {
          const root = roots.find((r) => isInside(r, d))
          if (root) void loadChildren(exactPath(d), root)
        }
      }),
    [roots],
  )

  const virt = useVirtualizer({ count: rows.length, getScrollElement: () => scrollRef.current, estimateSize: () => 22, overscan: 20 })

  // «Показать в проводнике»: папки над файлом догрузились, строка появилась — прокрутить к ней
  useEffect(() => {
    if (!state.reveal) return
    const idx = rows.findIndex((r) => samePath(r.path, state.reveal!))
    if (idx < 0) return
    virt.scrollToIndex(idx, { align: 'center' })
    useTree.setState({ reveal: null })
  }, [rows, state.reveal])

  const activate = useCallback((row: Row, pin: boolean, side = false) => {
    useTree.getState().select(row.path)
    if (row.kind === 'dir') {
      const open = row.isRoot ? useTree.getState().expanded[k(row.path)] !== false : !!useTree.getState().expanded[k(row.path)]
      useTree.getState().setExpanded(row.path, !open)
    } else if (row.kind === 'file' || row.kind === 'symlink') openEditor('file', { path: row.path }, { preview: !pin, side })
  }, [])

  const onKey = (e: React.KeyboardEvent) => {
    const idx = rows.findIndex((r) => state.selected && samePath(r.path, state.selected))
    const cur = rows[idx]
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const next = rows[Math.max(0, Math.min(rows.length - 1, idx + (e.key === 'ArrowDown' ? 1 : -1)))]
      if (next) {
        state.select(next.path)
        virt.scrollToIndex(rows.indexOf(next))
      }
    } else if (cur && e.key === 'ArrowRight' && cur.kind === 'dir') state.setExpanded(cur.path, true)
    else if (cur && e.key === 'ArrowLeft') {
      if (cur.kind === 'dir' && state.expanded[k(cur.path)]) state.setExpanded(cur.path, false)
      else state.select(dirname(cur.path))
    } else if (cur && e.key === 'Enter') activate(cur, true, isModKey(e))
    else if (cur && e.key === 'F2' && !cur.isRoot) state.edit({ kind: 'rename', path: cur.path })
    else if (cur && e.key === 'Delete' && !cur.isRoot) void trashPath(cur.path)
  }

  return (
    <div className="file-tree" ref={scrollRef} tabIndex={0} onKeyDown={onKey}>
      <div style={{ height: virt.getTotalSize(), position: 'relative' }}>
        {virt.getVirtualItems().map((vi) => {
          const row = rows[vi.index]!
          const indent = 8 + row.depth * 12
          const style = { transform: `translateY(${vi.start}px)`, paddingLeft: indent }
          if (row.kind === 'edit') {
            const icon = state.editing?.kind === 'new-dir' ? 'folder' : 'file'
            return (
              <div key={'edit:' + row.path} className="tree-row" style={{ ...style, paddingLeft: indent + 16 }}>
                <i className={`codicon codicon-${icon}`} />
                <EditInput initial="" onDone={(v) => (v === null ? state.edit(null) : void commitEdit(v))} />
              </div>
            )
          }
          if (row.kind === 'loading' || row.kind === 'error')
            return (
              <div key={row.path} className={`tree-row muted ${row.kind}`} style={{ ...style, paddingLeft: indent + 16 }}>
                <span className="ellipsis">{row.name}</span>
              </div>
            )
          const isDir = row.kind === 'dir'
          const open = row.isRoot ? state.expanded[k(row.path)] !== false : !!state.expanded[k(row.path)]
          const fi = isDir ? null : fileIcon(row.path)
          const renaming = state.editing?.kind === 'rename' && samePath(state.editing.path, row.path)
          const selected = !!state.selected && samePath(state.selected, row.path)
          return (
            <div
              key={row.path}
              className={`tree-row${selected ? ' selected' : ''}${row.isRoot ? ' root' : ''}`}
              style={style}
              title={visibleName(row.path)}
              onClick={() => activate(row, false)}
              onDoubleClick={() => !isDir && activate(row, true)}
              onContextMenu={(e) => {
                state.select(row.path)
                showContextMenu(e, menuFor(row))
              }}
              draggable={!isDir}
              onDragStart={(e) => e.dataTransfer.setData('text/plain', row.path)}
            >
              {isDir ? <i className={`codicon codicon-chevron-${open ? 'down' : 'right'} twist`} /> : <span className="twist" />}
              {fi && <i className={`codicon codicon-${fi.icon}`} style={{ color: fi.color }} />}
              {renaming ? (
                <EditInput initial={row.name} onDone={(v) => (v === null ? state.edit(null) : void commitEdit(v))} />
              ) : (
                <span className="ellipsis">{visibleName(row.name)}</span>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

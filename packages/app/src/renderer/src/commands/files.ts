import type { FileEncoding, FileEol } from '@efpat/shared'
import { t } from '@efpat/shared/i18n'
import { invoke } from '../ipc'
import { useApp } from '../state/app'
import { useActiveEditor } from '../state/activeEditor'
import { useStatus } from '../state/status'
import { getDoc, isDirty, reloadDoc, setDocFormat } from '../files/documents'
import { fileIcon, LANGUAGE_LABELS, viewKindOf } from '../files/fileKinds'
import { basename, dirname } from '../files/paths'
import { fileIndex, type FileIndex } from '../files/fileIndex'
import { getDockApi, openEditor, type PanelMeta } from '../editors/registry'
import { createIn, useTree } from '../views/FileTree'
import { registerQuickProvider, useQuickInput, type QuickItem } from '../workbench/quickStore'
import { confirm } from '../workbench/Dialogs'
import { registerCommands } from './registry'
import { formatKey } from './keybindings'
import { isMac } from '../platform'

const ENCODINGS: [FileEncoding, string][] = [
  ['utf8', 'UTF-8'],
  ['utf8bom', t('UTF-8 с BOM')],
  ['windows1251', t('Windows-1251 (кириллица)')],
  ['utf16le', 'UTF-16 LE'],
  ['utf16be', 'UTF-16 BE'],
  ['windows1252', 'Windows-1252'],
  ['cp866', 'DOS-866'],
  ['koi8r', 'KOI8-R'],
  ['iso88591', 'ISO-8859-1'],
]
export const ENCODING_LABEL = Object.fromEntries(ENCODINGS) as Record<FileEncoding, string>

// строки Quick Open по списку файлов — один раз на список, а не на каждую набранную букву
const fileItemsOf = new WeakMap<FileIndex, QuickItem[]>()

function fileItems(idx: FileIndex): QuickItem[] {
  let items = fileItemsOf.get(idx)
  if (!items) {
    items = idx.files.map((f) => ({
      id: `file:${f.path}`,
      label: basename(f.path),
      filterText: f.rel,
      description: dirname(f.rel) === f.rel ? '' : dirname(f.rel),
      icon: fileIcon(f.path).icon,
      group: t('Файлы'),
      run: () => openEditor('file', { path: f.path }),
    }))
    fileItemsOf.set(idx, items)
  }
  return items
}

/** Путь файла в активной вкладке (файл или превью). */
export function activeFilePath(): string | undefined {
  const p = getDockApi()?.activePanel?.params as (PanelMeta & { path?: string }) | undefined
  return p && (p.__type === 'file' || p.__type === 'md-preview') ? p.path : undefined
}

function targetDir(): string | undefined {
  const sel = useTree.getState().selected
  const folders = useApp.getState().workspace?.folders ?? []
  if (sel) {
    const rows = useTree.getState().children
    const isDir = Object.values(rows).some((c) => Array.isArray(c) && c.some((e) => e.path === sel && e.kind === 'dir'))
    return isDir || folders.includes(sel) ? sel : dirname(sel)
  }
  return folders[0]
}

function pickEncoding(title: string, onPick: (e: FileEncoding) => void): void {
  const cur = useActiveEditor.getState().info?.encoding
  useQuickInput.getState().showPick({
    placeholder: title,
    activeId: cur,
    items: ENCODINGS.map(([id, label]) => ({ id, label, description: id === cur ? t('текущая') : undefined, run: () => onPick(id) })),
  })
}

export function registerFileCommands(): () => void {
  return registerCommands([
    {
      id: 'explorer.newFile',
      title: t('Новый файл…'),
      category: t('Проводник'),
      when: () => !!targetDir(),
      run: () => {
        useApp.getState().workspace && useLayoutShowExplorer()
        const d = targetDir()
        if (d) void createIn(d, 'new-file')
      },
    },
    {
      id: 'explorer.newFolder',
      title: t('Новая папка…'),
      category: t('Проводник'),
      when: () => !!targetDir(),
      run: () => {
        useLayoutShowExplorer()
        const d = targetDir()
        if (d) void createIn(d, 'new-dir')
      },
    },
    {
      id: 'explorer.refresh',
      title: t('Обновить проводник'),
      category: t('Проводник'),
      run: () => useTree.setState({ children: {} }),
    },
    { id: 'explorer.collapseAll', title: t('Свернуть все папки'), category: t('Проводник'), run: () => useTree.getState().collapseAll() },
    {
      id: 'markdown.showPreview',
      title: t('Открыть просмотр Markdown'),
      category: 'Markdown',
      when: () => !!activeFilePath() && viewKindOf(activeFilePath()!) === 'markdown',
      run: () => {
        const panel = getDockApi()?.activePanel
        if (panel) panel.api.updateParameters({ ...(panel.params as object), mode: 'preview' })
      },
    },
    {
      id: 'markdown.showPreviewToSide',
      title: t('Открыть просмотр Markdown сбоку'),
      category: 'Markdown',
      when: () => !!activeFilePath() && viewKindOf(activeFilePath()!) === 'markdown',
      run: () => openEditor('md-preview', { path: activeFilePath()! }, { side: true }),
    },
    {
      id: 'file.reopenWithEncoding',
      title: t('Открыть заново в другой кодировке'),
      category: t('Файл'),
      when: () => !!activeFilePath() && !!getDoc(activeFilePath()!),
      run: () =>
        pickEncoding(t('Открыть заново в кодировке'), async (enc) => {
          const doc = getDoc(activeFilePath()!)
          if (!doc) return
          if (isDirty(doc)) {
            const a = await confirm(t('Несохранённые изменения'), t('Правки будут потеряны. Продолжить?'), [
              { id: 'yes', label: t('Открыть заново'), primary: true },
              { id: 'cancel', label: t('Отмена') },
            ])
            if (a !== 'yes') return
          }
          await reloadDoc(doc, enc)
        }),
    },
    {
      id: 'file.saveWithEncoding',
      title: t('Сохранять в другой кодировке'),
      category: t('Файл'),
      when: () => !!activeFilePath() && !!getDoc(activeFilePath()!),
      run: () =>
        pickEncoding(t('Сохранять в кодировке (файл станет несохранённым)'), (enc) => {
          const doc = getDoc(activeFilePath()!)
          if (doc) void setDocFormat(doc, { encoding: enc })
        }),
    },
    {
      id: 'file.changeEncoding',
      title: t('Кодировка файла…'),
      category: t('Файл'),
      when: () => !!activeFilePath() && !!getDoc(activeFilePath()!),
      run: () =>
        useQuickInput.getState().showPick({
          placeholder: t('Что сделать с кодировкой'),
          items: [
            { id: 'reopen', label: t('Открыть заново в кодировке…'), run: () => void import('./registry').then((m) => m.executeCommand('file.reopenWithEncoding')) },
            { id: 'save', label: t('Сохранять в кодировке…'), run: () => void import('./registry').then((m) => m.executeCommand('file.saveWithEncoding')) },
          ],
        }),
    },
    {
      id: 'file.changeEol',
      title: t('Переводы строк (CRLF/LF)…'),
      category: t('Файл'),
      when: () => !!activeFilePath() && !!getDoc(activeFilePath()!),
      run: () => {
        const doc = getDoc(activeFilePath()!)
        if (!doc) return
        const set = (eol: FileEol) => () => void setDocFormat(doc, { eol })
        useQuickInput.getState().showPick({
          placeholder: t('Переводы строк при сохранении'),
          activeId: doc.eol,
          items: [
            { id: 'CRLF', label: 'CRLF (Windows)', run: set('CRLF') },
            { id: 'LF', label: 'LF (Unix)', run: set('LF') },
          ],
        })
      },
    },
    {
      id: 'file.revert',
      title: t('Перечитать файл с диска'),
      category: t('Файл'),
      when: () => !!activeFilePath() && !!getDoc(activeFilePath()!),
      run: async () => {
        const doc = getDoc(activeFilePath()!)
        if (doc) await reloadDoc(doc, doc.encoding)
      },
    },
    {
      id: 'file.copyPath',
      title: t('Копировать путь активного файла'),
      category: t('Файл'),
      when: () => !!activeFilePath(),
      run: () => navigator.clipboard.writeText(activeFilePath()!),
    },
    {
      id: 'file.revealInOs',
      title: isMac() ? t('Показать активный файл в Finder') : t('Показать активный файл в Проводнике Windows'),
      category: t('Файл'),
      when: () => !!activeFilePath(),
      run: () => invoke('shell.showItemInFolder', { path: activeFilePath()! }),
    },
  ])
}

function useLayoutShowExplorer(): void {
  void import('../state/layout').then((m) => m.useLayout.getState().showContainer('explorer'))
}

/** Файлы рабочей области в Quick Open (Ctrl+P). */
export function registerFileQuickProvider(): void {
  registerQuickProvider({
    prefix: '',
    title: t('Перейти'),
    placeholder: t('Поиск файла по имени («>» — команды, «?» — справка)'),
    items: async () => {
      const items: QuickItem[] = []
      for (const p of getDockApi()?.panels ?? []) {
        const meta = p.params as PanelMeta & { path?: string }
        items.push({
          id: `panel:${p.id}`,
          label: p.title ?? p.id,
          description: meta.path ? dirname(meta.path) : undefined,
          icon: meta.path ? fileIcon(meta.path).icon : 'window',
          group: t('Открытые вкладки'),
          run: () => p.api.setActive(),
        })
      }
      for (const w of useApp.getState().recent) {
        items.push({
          id: `ws:${w.id}`,
          label: w.name,
          description: w.folders[0],
          icon: 'root-folder',
          group: t('Недавние рабочие области'),
          run: () => void invoke('workspace.open', { folders: w.folders }),
        })
      }
      // файлы — последними: без запроса окно показывает только первые строки, вкладки и области важнее
      if (useApp.getState().workspace?.folders.length) {
        try {
          return items.concat(fileItems(await fileIndex()))
        } catch {
          // индекс недоступен — показываем остальное
        }
      }
      return items
    },
  })
}

/** Элементы строки состояния для активного редактора файла. */
export function syncEditorStatus(): () => void {
  const ids = ['editor.position', 'editor.indent', 'editor.encoding', 'editor.eol', 'editor.language']
  return useActiveEditor.subscribe((s) => {
    const st = useStatus.getState()
    const info = s.info
    if (!info) {
      ids.forEach((id) => st.removeItem(id))
      return
    }
    st.setItem({
      id: 'editor.position',
      alignment: 'right',
      priority: 10,
      text: info.selected
        ? t('Стр {line}, стлб {column} (выбрано {selected})', { line: info.line, column: info.column, selected: info.selected })
        : t('Стр {line}, стлб {column}', { line: info.line, column: info.column }),
      tooltip: t('Перейти к строке ({key})', { key: formatKey('ctrl+g') }),
    })
    st.setItem({
      id: 'editor.indent',
      alignment: 'right',
      priority: 20,
      text: info.insertSpaces ? t('Пробелы: {n}', { n: info.tabSize }) : t('Табуляция: {n}', { n: info.tabSize }),
    })
    st.setItem({
      id: 'editor.encoding',
      alignment: 'right',
      priority: 30,
      text: ENCODING_LABEL[info.encoding] ?? info.encoding,
      tooltip: t('Кодировка файла'),
      command: 'file.changeEncoding',
    })
    st.setItem({ id: 'editor.eol', alignment: 'right', priority: 40, text: info.eol, tooltip: t('Переводы строк'), command: 'file.changeEol' })
    const language = LANGUAGE_LABELS[info.language] ?? info.language
    st.setItem({
      id: 'editor.language',
      alignment: 'right',
      priority: 50,
      text: info.readOnly ? t('{language} · только чтение', { language }) : language,
    })
  })
}

export const FILE_KEYBINDING_HINT = formatKey('mod+s')

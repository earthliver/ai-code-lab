import type { editor } from 'monaco-editor/editor'
import type { FileEncoding, FileEol, TextFileInfo } from '@efpat/shared'
import { t } from '@efpat/shared/i18n'
import { invoke } from '../ipc'
import { loadMonaco } from '../monaco/loader'
import { notify } from '../state/notify'
import { confirm } from '../workbench/Dialogs'
import { onFsChanged } from './fsEvents'
import { languageOf } from './fileKinds'
import { basename, samePath } from './paths'

export interface Doc {
  path: string
  model: editor.ITextModel
  encoding: FileEncoding
  eol: FileEol
  etag: string
  size: number
  readOnly: boolean
  truncated: boolean
  binary: boolean
  mixedEol: boolean
  savedVersion: number
  /** файл изменён на диске, пока в редакторе были несохранённые правки */
  conflict: boolean
  /** файл удалён на диске */
  deleted: boolean
}

interface Entry {
  doc: Doc
  refs: number
  listeners: Set<() => void>
}

const docs = new Map<string, Entry>()
const loading = new Map<string, Promise<Doc>>()
const key = (p: string) => p.toLowerCase()

function emit(e: Entry): void {
  e.listeners.forEach((l) => l())
}

export function isDirty(doc: Doc): boolean {
  return doc.model.getAlternativeVersionId() !== doc.savedVersion
}

async function createDoc(path: string, encoding?: FileEncoding): Promise<Doc> {
  const monaco = await loadMonaco()
  const info: TextFileInfo = await invoke('fs.readText', encoding ? { path, encoding } : { path })
  const uri = monaco.Uri.file(path)
  monaco.editor.getModel(uri)?.dispose()
  const model = monaco.editor.createModel(info.text, languageOf(path), uri)
  model.setEOL(info.eol === 'CRLF' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF)
  return {
    path,
    model,
    encoding: info.encoding,
    eol: info.eol,
    etag: info.etag,
    size: info.size,
    readOnly: info.readOnly,
    truncated: info.truncated,
    binary: info.binary,
    mixedEol: info.mixedEol,
    savedVersion: model.getAlternativeVersionId(),
    conflict: false,
    deleted: false,
  }
}

/** Взять документ (загрузить при первом обращении). Парный вызов — releaseDoc. */
export async function acquireDoc(path: string): Promise<Doc> {
  const k = key(path)
  const existing = docs.get(k)
  if (existing) {
    existing.refs++
    return existing.doc
  }
  let p = loading.get(k)
  if (!p) {
    p = createDoc(path)
    loading.set(k, p)
  }
  try {
    const doc = await p
    const entry = docs.get(k)
    if (entry) entry.refs++
    else docs.set(k, { doc, refs: 1, listeners: new Set() })
    return doc
  } finally {
    loading.delete(k)
  }
}

export function releaseDoc(path: string): void {
  const k = key(path)
  const e = docs.get(k)
  if (!e) return
  e.refs--
  if (e.refs <= 0) {
    e.doc.model.dispose()
    docs.delete(k)
  }
}

export function subscribeDoc(path: string, l: () => void): () => void {
  const e = docs.get(key(path))
  if (!e) return () => undefined
  e.listeners.add(l)
  const d = e.doc.model.onDidChangeContent(() => l())
  return () => {
    e.listeners.delete(l)
    d.dispose()
  }
}

export function getDoc(path: string): Doc | undefined {
  return docs.get(key(path))?.doc
}

export function openDocs(): Doc[] {
  return [...docs.values()].map((e) => e.doc)
}

function modelText(doc: Doc): string {
  return doc.model.getValue()
}

/** Сохранить документ. При изменении файла на диске спрашивает, перезаписывать ли. */
export async function saveDoc(doc: Doc, opts: { force?: boolean } = {}): Promise<boolean> {
  if (doc.readOnly) {
    notify('warning', t('«{name}» открыт только для чтения', { name: basename(doc.path) }))
    return false
  }
  const res = await invoke('fs.writeText', {
    path: doc.path,
    text: modelText(doc),
    encoding: doc.encoding,
    eol: doc.eol,
    expectedEtag: doc.deleted ? undefined : doc.etag,
    force: opts.force,
  })
  if (!res.ok) {
    const answer = await confirm(
      t('Файл изменён на диске'),
      t('«{name}» изменили другой программой после открытия.', { name: basename(doc.path) }),
      [
        { id: 'overwrite', label: t('Перезаписать'), primary: true },
        { id: 'compare', label: t('Сравнить') },
        { id: 'cancel', label: t('Отмена') },
      ],
      'cancel',
      t('Перезаписать — сохранить вашу версию поверх. Сравнить — открыть обе версии рядом.'),
    )
    if (answer === 'overwrite') return saveDoc(doc, { force: true })
    if (answer === 'compare') {
      const { openEditor } = await import('../editors/registry')
      openEditor('diff', { kind: 'disk', path: doc.path })
    }
    return false
  }
  doc.etag = res.etag
  doc.savedVersion = doc.model.getAlternativeVersionId()
  doc.conflict = false
  doc.deleted = false
  const e = docs.get(key(doc.path))
  if (e) emit(e)
  return true
}

/** Перечитать с диска (с другой кодировкой — «Открыть заново в кодировке»). Несохранённые правки теряются. */
export async function reloadDoc(doc: Doc, encoding?: FileEncoding): Promise<void> {
  const monaco = await loadMonaco()
  const info = await invoke('fs.readText', encoding ? { path: doc.path, encoding } : { path: doc.path })
  doc.model.pushEditOperations([], [{ range: doc.model.getFullModelRange(), text: info.text }], () => null)
  doc.model.setEOL(info.eol === 'CRLF' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF)
  Object.assign(doc, {
    encoding: info.encoding,
    eol: info.eol,
    etag: info.etag,
    size: info.size,
    readOnly: info.readOnly,
    truncated: info.truncated,
    mixedEol: info.mixedEol,
    conflict: false,
    deleted: false,
  })
  doc.savedVersion = doc.model.getAlternativeVersionId()
  const e = docs.get(key(doc.path))
  if (e) emit(e)
}

/** Сменить кодировку или перевод строки, с которыми файл будет сохранён. */
export async function setDocFormat(doc: Doc, patch: { encoding?: FileEncoding; eol?: FileEol }): Promise<void> {
  if (patch.encoding) doc.encoding = patch.encoding
  if (patch.eol) {
    const monaco = await loadMonaco()
    doc.eol = patch.eol
    doc.model.pushEOL(patch.eol === 'CRLF' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF)
  }
  // смена формата — изменение файла: помечаем как несохранённый
  doc.savedVersion = -1
  const e = docs.get(key(doc.path))
  if (e) emit(e)
}

// изменения на диске: чистые документы перечитываются тихо, грязные — помечаются конфликтом
onFsChanged((paths) => {
  for (const e of docs.values()) {
    if (!paths.some((p) => samePath(p, e.doc.path))) continue
    void (async () => {
      const st = await invoke('fs.stat', { path: e.doc.path })
      if (!st.exists) {
        e.doc.deleted = true
        emit(e)
        return
      }
      if (st.etag === e.doc.etag) return
      if (!isDirty(e.doc)) await reloadDoc(e.doc, e.doc.encoding)
      else {
        e.doc.conflict = true
        emit(e)
      }
    })()
  }
})

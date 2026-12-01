import { create } from 'zustand'
import type { FileEncoding, FileEol } from '@efpat/shared'

/** Сведения об активном редакторе файла — для строки состояния. */
export interface ActiveEditorInfo {
  panelId: string
  path: string
  line: number
  column: number
  selected: number
  encoding: FileEncoding
  eol: FileEol
  language: string
  tabSize: number
  insertSpaces: boolean
  readOnly: boolean
}

interface ActiveEditorState {
  info: ActiveEditorInfo | null
  set: (info: ActiveEditorInfo | null) => void
  patch: (panelId: string, p: Partial<ActiveEditorInfo>) => void
}

export const useActiveEditor = create<ActiveEditorState>((set, get) => ({
  info: null,
  set: (info) => set({ info }),
  patch: (panelId, p) => {
    const cur = get().info
    if (cur && cur.panelId === panelId) set({ info: { ...cur, ...p } })
  },
}))

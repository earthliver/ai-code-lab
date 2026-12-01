import { create } from 'zustand'

/** Запись панели «Проблемы». Источники (скилы, позже git и др.) пишут каждый свой список. */
export interface Problem {
  source: string
  severity: 'warning' | 'error'
  /** что за объект: имя скила, файл */
  label: string
  message: string
  file?: string
  line?: number
  /** свой переход по щелчку (блок агента и т. п.) — вместо открытия файла */
  run?: () => void
}

interface ProblemsState {
  bySource: Record<string, Problem[]>
  set: (source: string, list: Problem[]) => void
}

export const useProblems = create<ProblemsState>((set) => ({
  bySource: {},
  set: (source, list) => set((s) => ({ bySource: { ...s.bySource, [source]: list } })),
}))

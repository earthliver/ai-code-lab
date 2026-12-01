import { create } from 'zustand'
import type { SkillsSnapshot } from '@efpat/shared/agentkit'
import { historyCall } from '../history/client'
import { useApp } from '../state/app'
import { useProblems } from '../state/problems'

/** Каталог скилов из history-процесса (agent-kit). Опрос раз в 15 с, как у расширения. */
interface SkillsState {
  snap: SkillsSnapshot | null
  error: string | null
  refresh: () => Promise<void>
}

let timer: number | undefined
const POLL_MS = 15_000

export const useSkills = create<SkillsState>((set) => ({
  snap: null,
  error: null,
  refresh: async () => {
    window.clearTimeout(timer)
    const s = useApp.getState()
    try {
      const snap = await historyCall<SkillsSnapshot>('skills.list', {
        folders: s.workspace?.folders ?? [],
        includeBuiltin: s.settings?.skills.includeBuiltin ?? true,
      })
      set({ snap, error: null })
      useProblems.getState().set(
        'skills',
        snap.skills.flatMap((k) =>
          k.problems.map((message) => ({ source: 'skills', severity: 'warning' as const, label: k.name, message, file: k.file ?? undefined, line: 1 })),
        ),
      )
    } catch (e) {
      set({ error: (e as Error).message })
    }
    timer = window.setTimeout(() => {
      if (document.visibilityState === 'visible') void useSkills.getState().refresh()
      else timer = window.setTimeout(() => void useSkills.getState().refresh(), POLL_MS)
    }, POLL_MS)
  },
}))

/** при смене рабочей области список «проекта» другой */
let lastWs: string | undefined
useApp.subscribe((s) => {
  const ws = (s.workspace?.folders ?? []).join('|') + '|' + String(s.settings?.skills.includeBuiltin)
  if (ws !== lastWs && s.ready) {
    lastWs = ws
    void useSkills.getState().refresh()
  }
})

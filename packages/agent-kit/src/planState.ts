import type { ItemState, PlanNodeView, PlanView } from '@efpat/shared/agentkit'
import { t } from '@efpat/shared/i18n'
import type { EvidenceMap } from './evidence'
import type { ItemEvidence, Plan, PlanItem, ProgressFile } from './types'

/** Явные решения пользователя по пунктам плана (ключ пункта → done/open). */
export type Overrides = Map<string, 'done' | 'open'>

/**
 * Улика решает, сделан пункт или нет; явная отметка пользователя решает поверх улики. Без этого
 * автоматика затирала бы ручную правку на каждом обновлении. Перенесено из claude-agents-view
 * (src/planView.ts); ручные отметки там жили в globalState VS Code, здесь — в user.db.
 */
export function stateOf(item: PlanItem, overrides: Overrides, ev: EvidenceMap, autoCheck: boolean): ItemState {
  const override = overrides.get(item.key)
  const auto = autoCheck && (ev.get(item.key)?.done ?? false)
  if (override === 'done') return auto ? 'auto-done' : 'manual-done'
  if (override === 'open') return 'manual-open'
  return auto ? 'auto-done' : 'auto-open'
}

export function isDone(state: ItemState): boolean {
  return state === 'auto-done' || state === 'manual-done'
}

export function leavesOf(item: PlanItem): PlanItem[] {
  return item.isGroup ? item.children.flatMap(leavesOf) : [item]
}

function describe(state: ItemState, ev: ItemEvidence | undefined): string {
  if (state === 'manual-done') return t('вручную')
  if (state === 'manual-open') return ev?.done ? t('снято вручную') : ''
  if (state === 'auto-done') {
    if (ev?.reason) return ev.reason
    const first = ev?.hits[0]
    return first ? t('авто · {text}', { text: first.token.text }) : t('авто')
  }
  // не сделан: показываем, что улика есть, но не вся
  if (ev && ev.hits.length && ev.missingPaths.length) return t('частично {hits}/{total}', { hits: ev.hits.length, total: ev.tokens.length })
  return ''
}

export function planToView(plan: Plan, ev: EvidenceMap, overrides: Overrides, autoCheck: boolean, progress?: ProgressFile): PlanView {
  let done = 0
  let auto = 0
  let manual = 0
  let total = 0
  const node = (item: PlanItem): PlanNodeView => {
    if (item.isGroup) {
      const leaves = leavesOf(item)
      return {
        key: item.key,
        text: item.text,
        line: item.line,
        isGroup: true,
        done: leaves.filter((l) => isDone(stateOf(l, overrides, ev, autoCheck))).length,
        total: leaves.length,
        children: item.children.map(node),
      }
    }
    const e = ev.get(item.key)
    const state = stateOf(item, overrides, ev, autoCheck)
    total++
    if (isDone(state)) {
      done++
      if (state === 'manual-done') manual++
      else auto++
    }
    return {
      key: item.key,
      text: item.text,
      line: item.line,
      isGroup: false,
      state,
      auto: autoCheck && (e?.done ?? false),
      describe: describe(state, e),
      evidence: e
        ? {
            hits: e.hits.map((h) => ({ text: h.token.text, detail: h.detail })),
            missing: e.missingPaths.map((t) => t.text),
            tokens: e.tokens.length,
            reason: e.reason,
          }
        : undefined,
      children: [],
    }
  }
  const items = plan.items.map(node)
  return {
    filePath: plan.filePath,
    title: plan.title,
    mtimeMs: plan.mtimeMs,
    fromSession: plan.fromSession,
    progress: { done, total, auto, manual },
    items,
    progressFile: progress?.filePath,
    hasOverrides: overrides.size > 0,
  }
}

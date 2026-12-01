import { readFile, stat } from 'node:fs/promises'
import { isBlockedPath } from '@efpat/shared/dangerousPath'
import type { PlanItem, ProgressFile, ProgressMark } from './types'

// ---------------------------------------------------------------------------
// <план>.progress.json — отметки, которые пишет сама сессия по подсказке хука plan-progress.
// Самая надёжная улика: её произносит тот, кто работу и делал. Файл пишет другой процесс,
// поэтому любая его порча молча игнорируется.

/** `serene-yawning-ladybug.md` -> `serene-yawning-ladybug.progress.json` */
export function progressPathFor(planPath: string): string {
  return planPath.replace(/\.md$/i, '') + '.progress.json'
}

function marksOf(value: unknown): ProgressMark[] {
  if (!Array.isArray(value)) return []
  const out: ProgressMark[] = []
  for (const raw of value) {
    if (typeof raw === 'string') {
      out.push({ text: raw })
      continue
    }
    if (!raw || typeof raw !== 'object') continue
    const m = raw as Record<string, unknown>
    const line = typeof m.line === 'number' && Number.isFinite(m.line) ? m.line : undefined
    const text = typeof m.text === 'string' && m.text.trim() ? m.text.trim() : undefined
    const note = typeof m.note === 'string' && m.note.trim() ? m.note.trim() : undefined
    if (line === undefined && !text) continue
    out.push({ line, text, note })
  }
  return out
}

/** `trusted` — папки планов: сетевой путь вне их не читается (см. readPlan). */
export async function loadProgress(planPath: string, trusted: readonly string[] = []): Promise<ProgressFile | undefined> {
  const filePath = progressPathFor(planPath)
  if (isBlockedPath(filePath, trusted)) return undefined
  try {
    const st = await stat(filePath)
    const raw = JSON.parse(await readFile(filePath, 'utf8')) as Record<string, unknown>
    return { filePath, mtimeMs: st.mtimeMs, done: marksOf(raw.done), notDone: marksOf(raw.notDone) }
  } catch {
    return undefined
  }
}

function normalizeMark(s: string): string {
  return s
    .toLowerCase()
    .replace(/[`*_[\]()]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Сопоставление отметки с пунктом. По номеру строки — надёжно, но Claude может посчитать её
 * от нуля, поэтому принимаем оба варианта. По тексту — по началу строки.
 */
export function matchMark(item: PlanItem, marks: ProgressMark[]): ProgressMark | undefined {
  for (const mark of marks) {
    if (mark.line !== undefined && (mark.line === item.line + 1 || mark.line === item.line)) return mark
  }
  const itemText = normalizeMark(item.text)
  if (!itemText) return undefined
  for (const mark of marks) {
    if (!mark.text) continue
    const markText = normalizeMark(mark.text)
    if (markText.length < 4) continue
    if (itemText === markText || itemText.startsWith(markText) || markText.startsWith(itemText.slice(0, 40))) return mark
  }
  return undefined
}

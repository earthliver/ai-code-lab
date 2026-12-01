import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { isBlockedPath } from '@efpat/shared/dangerousPath'
import { tokensOf } from './evidence'
import type { Plan, PlanItem } from './types'

/*
 * План сессии: разбор markdown и отметки, которые ставит сама сессия.
 * Перенесено из claude-agents-view (src/planIndex.ts, src/planProgress.ts).
 */

const HEADING_RE = /^(#{1,6})\s+(.*)$/
const LIST_RE = /^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/
const CHECKBOX_RE = /^\[([ xX])\]\s*(.*)$/
const FENCE_RE = /^\s*(```|~~~)/

function clean(text: string): string {
  return text
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]*)\*\*/g, '$1')
    .replace(/(^|\W)\*([^*]+)\*/g, '$1$2')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * План — обычный markdown, который написал Claude: заголовки становятся группами, списки верхнего
 * уровня — пунктами. Вложенные списки не берём (кроме явных `- [ ]`): они почти всегда
 * детализация одного пункта, и от них дерево превращается в простыню.
 */
export function parsePlan(filePath: string, mtimeMs: number, source: string, fromSession: boolean, maxItems: number): Plan {
  const lines = source.split(/\r?\n/)
  const roots: PlanItem[] = []
  const flat: PlanItem[] = []
  const seen = new Map<string, number>()
  let title = basename(filePath, '.md')
  let titleSeen = false
  const stack: { level: number; item: PlanItem }[] = []
  let inFence = false

  const push = (text: string, depth: number, isGroup: boolean, fileChecked: boolean, line: number): PlanItem | undefined => {
    if (flat.length >= maxItems || !text) return undefined
    const base = `${isGroup ? 'g' : 't'}:${text.toLowerCase()}`
    const n = (seen.get(base) ?? 0) + 1
    seen.set(base, n)
    const item: PlanItem = { key: `${base}#${n}`, text, depth, isGroup, fileChecked, line, body: '', tokens: [], children: [] }
    flat.push(item)
    return item
  }

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!
    if (FENCE_RE.test(raw)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue

    const heading = HEADING_RE.exec(raw)
    if (heading) {
      const level = heading[1]!.length
      const text = clean(heading[2]!)
      if (level === 1 && !titleSeen) {
        titleSeen = true
        if (text) title = text
        continue
      }
      // заголовки складываются в стек по уровню, поэтому `###` попадает внутрь `##`
      while (stack.length && stack[stack.length - 1]!.level >= level) stack.pop()
      const parent = stack.length ? stack[stack.length - 1]!.item : undefined
      const item = push(text, stack.length, true, false, i)
      if (item) {
        if (parent) parent.children.push(item)
        else roots.push(item)
        stack.push({ level, item })
      }
      continue
    }

    const list = LIST_RE.exec(raw)
    if (!list) continue
    const indent = list[1]!.replace(/\t/g, '  ').length
    const box = CHECKBOX_RE.exec(list[2]!.trim())
    if (indent >= 2 && !box) continue
    const text = clean(box ? box[2]! : list[2]!)
    const group = stack.length ? stack[stack.length - 1]!.item : undefined
    const item = push(text, stack.length, false, box ? box[1]!.toLowerCase() === 'x' : false, i)
    if (!item) continue
    if (group) group.children.push(item)
    else roots.push(item)
  }

  for (const item of flat) {
    if (item.isGroup) continue
    item.body = blockOf(lines, item.line)
    item.tokens = tokensOf(item.body)
  }
  return { filePath, title, mtimeMs, fromSession, items: roots, flat }
}

/**
 * Текст пункта вместе с вложенными строками: дерево их не показывает, но пути к файлам Claude
 * пишет как раз в них — улики читаются со всего блока до следующего заголовка или пункта.
 */
function blockOf(lines: string[], start: number): string {
  const out: string[] = [lines[start] ?? '']
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i]!
    if (HEADING_RE.test(line)) break
    const list = LIST_RE.exec(line)
    const indent = (/^\s*/.exec(line)?.[0] ?? '').replace(/\t/g, '  ').length
    if (list && indent < 2) break
    if (line.trim() !== '' && indent === 0 && !list) break
    out.push(line)
  }
  return out.join('\n')
}

/**
 * Путь из сессии может указывать на ещё не созданный файл: имя резервируется при входе в режим.
 * Сетевой путь не читается (NTLM-хеш хосту), если он не внутри доверенной папки (`trusted` — папки планов).
 */
export async function readPlan(filePath: string, fromSession: boolean, maxItems: number, trusted: readonly string[] = []): Promise<Plan | undefined> {
  if (isBlockedPath(filePath, trusted)) return undefined
  try {
    const st = await stat(filePath)
    return parsePlan(filePath, st.mtimeMs, await readFile(filePath, 'utf8'), fromSession, maxItems)
  } catch {
    return undefined
  }
}

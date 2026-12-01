/** Кусок unified diff: начало в старой и новой версии и строки с первым символом « », «+», «-», «\». */
export interface PatchHunk {
  oldStart: number
  newStart: number
  lines: string[]
}

/**
 * Патч одного файла (как его отдают GitLab `diff` и GitHub `patch`) → куски. Заголовки `diff --git`, `---`, `+++`,
 * `index` пропускаются; строки до первого `@@` — тоже.
 */
export function parseUnifiedPatch(patch: string): PatchHunk[] {
  const out: PatchHunk[] = []
  let cur: PatchHunk | null = null
  for (const line of patch.replace(/\r\n/g, '\n').split('\n')) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (h) {
      cur = { oldStart: Number(h[1]), newStart: Number(h[2]), lines: [] }
      out.push(cur)
      continue
    }
    if (!cur) continue
    if (line === '' || /^[ +\-\\]/.test(line)) cur.lines.push(line === '' ? ' ' : line)
  }
  // хвостовая пустая строка патча — не строка файла
  for (const c of out) while (c.lines.length && c.lines[c.lines.length - 1] === ' ') c.lines.pop()
  return out
}

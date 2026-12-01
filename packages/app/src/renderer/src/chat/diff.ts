export interface DiffLine {
  kind: 'add' | 'del' | 'ctx' | 'gap'
  text: string
  oldNo?: number
  newNo?: number
}

interface Hunk {
  oldStart: number
  newStart: number
  lines: string[]
}

/** Строки диффа из structuredPatch (его отдаёт Edit/Write в tool_use_result). */
export function fromStructuredPatch(hunks: Hunk[]): DiffLine[] {
  const out: DiffLine[] = []
  hunks.forEach((h, i) => {
    if (i > 0) out.push({ kind: 'gap', text: '…' })
    let o = h.oldStart
    let n = h.newStart
    for (const raw of h.lines) {
      const sign = raw[0]
      const text = raw.slice(1)
      if (sign === '-') out.push({ kind: 'del', text, oldNo: o++ })
      else if (sign === '+') out.push({ kind: 'add', text, newNo: n++ })
      else if (sign === '\\') continue
      else out.push({ kind: 'ctx', text, oldNo: o++, newNo: n++ })
    }
  })
  return out
}

/**
 * Дифф правки Codex (`ApplyPatch`, поле diff): unified-ханки «@@ -a,b +c,d @@» без заголовков файлов. Без ханков —
 * это весь текст файла: новый файл — строки добавлены, удалённый — удалены.
 */
export function fromUnifiedDiff(diff: string, change?: string): DiffLine[] {
  const lines = diff.replace(/\r?\n$/, '').split(/\r?\n/)
  if (!lines.some((l) => l.startsWith('@@'))) {
    const del = change === 'delete'
    return lines
      .filter((l) => !/^(---|\+\+\+) /.test(l))
      .map((l, i) => {
        const text = /^[+-]/.test(l) ? l.slice(1) : l
        return del ? { kind: 'del' as const, text, oldNo: i + 1 } : { kind: 'add' as const, text, newNo: i + 1 }
      })
  }
  const hunks: Hunk[] = []
  for (const l of lines) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l)
    if (h) hunks.push({ oldStart: Number(h[1]), newStart: Number(h[2]), lines: [] })
    else if (hunks.length && !/^(---|\+\+\+) /.test(l)) hunks[hunks.length - 1]!.lines.push(l)
  }
  return fromStructuredPatch(hunks)
}

/** Построчный дифф двух текстов (LCS) — когда готового patch нет. Для крупных текстов — грубо. */
export function lineDiff(a: string, b: string, context = 3): DiffLine[] {
  const A = a.split(/\r?\n/)
  const B = b.split(/\r?\n/)
  if (A.length * B.length > 4_000_000) {
    return [...A.map((t) => ({ kind: 'del' as const, text: t })), ...B.map((t) => ({ kind: 'add' as const, text: t }))]
  }
  const m = A.length
  const n = B.length
  const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1))
  for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) dp[i]![j] = A[i] === B[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!)
  const all: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < m && j < n) {
    if (A[i] === B[j]) {
      all.push({ kind: 'ctx', text: A[i]!, oldNo: i + 1, newNo: j + 1 })
      i++
      j++
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      all.push({ kind: 'del', text: A[i]!, oldNo: i + 1 })
      i++
    } else {
      all.push({ kind: 'add', text: B[j]!, newNo: j + 1 })
      j++
    }
  }
  while (i < m) all.push({ kind: 'del', text: A[i]!, oldNo: ++i })
  while (j < n) all.push({ kind: 'add', text: B[j]!, newNo: ++j })
  // свернуть длинные неизменённые участки
  const keep = new Set<number>()
  all.forEach((l, idx) => {
    if (l.kind !== 'ctx') for (let k = Math.max(0, idx - context); k <= Math.min(all.length - 1, idx + context); k++) keep.add(k)
  })
  const out: DiffLine[] = []
  let gap = false
  all.forEach((l, idx) => {
    if (keep.has(idx)) {
      out.push(l)
      gap = false
    } else if (!gap) {
      out.push({ kind: 'gap', text: '…' })
      gap = true
    }
  })
  return out
}

export function diffStats(lines: DiffLine[]): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const l of lines) {
    if (l.kind === 'add') added++
    if (l.kind === 'del') removed++
  }
  return { added, removed }
}

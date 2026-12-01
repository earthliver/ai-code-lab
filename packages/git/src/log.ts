import type { GitCommit, GraphRow } from '@efpat/shared/git'

/** Формат `git log`: поля через 0x1F, записи через 0x1E (в теме коммита их не бывает). */
export const LOG_FORMAT = '--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%D%x1f%s%x1e'

export function parseLog(out: string): GitCommit[] {
  const list: GitCommit[] = []
  for (const raw of out.split('\x1e')) {
    const rec = raw.replace(/^\s+/, '')
    if (!rec) continue
    const [hash, parents, author, email, at, refs, subject] = rec.split('\x1f')
    if (!hash || hash.length < 7) continue
    list.push({
      hash,
      parents: parents ? parents.split(' ').filter(Boolean) : [],
      author: author ?? '',
      email: email ?? '',
      date: Number(at) * 1000,
      refs: refs
        ? refs
            .split(', ')
            .map((r) => r.replace(/^HEAD -> /, 'HEAD → '))
            .filter(Boolean)
        : [],
      subject: subject ?? '',
    })
  }
  return list
}

/**
 * Простой граф истории по колонкам (как «git log --graph», но данными для отрисовки).
 * Колонка ждёт конкретный коммит; у коммита первая родительская линия продолжает его колонку,
 * остальные родители занимают свободные. Коммиты должны идти дети раньше родителей (--topo-order).
 */
export function layoutGraph(commits: GitCommit[]): GraphRow[] {
  const lanes: (string | null)[] = []
  const colors: number[] = []
  let nextColor = 0
  const rows: GraphRow[] = []
  const free = (except = -1) => {
    const i = lanes.findIndex((l, k) => l === null && k !== except)
    return i >= 0 ? i : lanes.length
  }
  for (const c of commits) {
    let lane = lanes.indexOf(c.hash)
    const isNew = lane < 0
    if (isNew) {
      lane = free()
      colors[lane] = nextColor++
    }
    const before = lanes.length
    const up: GraphRow['up'] = []
    // колонки, которые идут сквозь эту строку (ждут другие коммиты)
    const through: number[] = []
    for (let k = 0; k < lanes.length; k++) {
      if (lanes[k] === null) continue
      if (lanes[k] === c.hash) up.push({ from: k, to: lane })
      else {
        up.push({ from: k, to: k })
        through.push(k)
      }
    }
    // сходящиеся ветки: все колонки, ждавшие этот коммит, освобождаются
    for (let k = 0; k < lanes.length; k++) if (lanes[k] === c.hash) lanes[k] = null
    const color = colors[lane] ?? 0
    const down: GraphRow['down'] = through.map((k) => ({ from: k, to: k }))
    const [first, ...rest] = c.parents
    if (first) {
      // первый родитель уже ждёт в другой колонке — линия туда, своя колонка освобождается
      const existing = lanes.indexOf(first)
      if (existing >= 0 && existing < lane) down.push({ from: lane, to: existing })
      else if (existing > lane) {
        // родитель ждёт правее — забираем его в свою колонку: основная линия остаётся левой
        lanes[lane] = first
        lanes[existing] = null
        const t = down.find((d) => d.from === existing && d.to === existing)
        if (t) t.to = lane
        down.push({ from: lane, to: lane })
      } else {
        lanes[lane] = first
        down.push({ from: lane, to: lane })
      }
    }
    for (const p of rest) {
      let j = lanes.indexOf(p)
      if (j < 0) {
        j = free(lane)
        lanes[j] = p
        colors[j] = nextColor++
      }
      down.push({ from: lane, to: j })
    }
    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop()
    rows.push({ lane, width: Math.max(before, lanes.length, lane + 1), up, down, color })
  }
  return rows
}

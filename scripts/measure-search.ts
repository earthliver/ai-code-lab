// Замер поиска на готовом индексе: node --import tsx scripts/measure-search.ts [--db путь] ["запрос" ...]
// По умолчанию — набор проверочных запросов из плана (морфология, подстроки, поля, даты).
import { resolve } from 'node:path'
import { IndexStore, search } from '@efpat/history'

const args = process.argv.slice(2)
const dbPath = args.includes('--db') ? resolve(args[args.indexOf('--db') + 1]!) : resolve(import.meta.dirname, '..', '.tmp', 'index-measure', 'index.db')
const own = args.filter((a, i) => a !== '--db' && args[i - 1] !== '--db')
const queries = own.length
  ? own
  : ['отчёт', 'ОТЧЁТ', 'отчет', 'запросы', 'запросом', '*Board*', 'cmd:npm', 'in:prompt after:-7d', 'tool:mcp__jira*', '"план реализации"', 'загрузка OR букинги', 'прокси -npm', 'is:error in:result', 'has:subagents субагент', 'date:2026-09 in:plan', 'отпуск* проект:sales', 'файл', 'the', 'а']

const store = new IndexStore(dbPath)
const times: number[] = []
for (const qy of queries) {
  // первый прогон прогревает кэш страниц, меряем второй
  search(store, null, { query: qy })
  const r = search(store, null, { query: qy })
  times.push(r.ms)
  const g = r.groups[0]
  const h = g?.hits[0]
  const snip = h ? h.snippet.text.slice(0, 90).replace(/\s+/g, ' ') : ''
  const marked = h ? h.snippet.ranges.slice(0, 3).map(([a, b]) => h.snippet.text.slice(a, b)).join('|') : ''
  console.log(`${qy.padEnd(28)} ${String(r.total).padStart(7)} совп. ${String(r.sessions).padStart(4)} сесс. ${r.ms.toFixed(0).padStart(5)} мс  [${marked}] ${r.errors.join('; ')}`)
  if (process.env.VERBOSE) console.log('   ', g?.session.title, '—', snip)
}
times.sort((a, b) => a - b)
console.log(`медиана ${times[Math.floor(times.length / 2)]!.toFixed(0)} мс, p95 ${times[Math.floor(times.length * 0.95)]!.toFixed(0)} мс, максимум ${times.at(-1)!.toFixed(0)} мс`)
store.close()

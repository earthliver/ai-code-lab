// Замер индексатора на настоящих журналах: node --import tsx scripts/measure-index.ts [--keep] [--db путь]
// Журналы ~/.claude только читаются; база — во временной папке .tmp/index-measure (или --db).
import { statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { Indexer, IndexStore } from '@efpat/history'

const args = process.argv.slice(2)
const dbPath = args.includes('--db') ? resolve(args[args.indexOf('--db') + 1]!) : resolve(import.meta.dirname, '..', '.tmp', 'index-measure', 'index.db')
if (!args.includes('--keep')) IndexStore.remove(dbPath)

const store = new IndexStore(dbPath)
let quickAt = 0
const t0 = Date.now()
const indexer = new Indexer(store, {
  claudeDir: process.env.EFPAT_CLAUDE_DIR ?? join(homedir(), '.claude'),
  log: (level, msg) => console.log(`[${level}] ${msg}`),
  onProgress: (p) => {
    if (p.phase === 'full' && !quickAt) {
      quickAt = Date.now() - t0
      const n = store.db.prepare('SELECT count(*) AS n FROM session').get() as { n: number }
      console.log(`быстрый проход: ${quickAt} мс, сессий в списке: ${n.n}`)
    }
  },
})
// --limit N: только N самых больших журналов (для профилирования)
if (args.includes('--limit')) {
  const n = Number(args[args.indexOf('--limit') + 1])
  const orig = indexer.listSources.bind(indexer)
  indexer.listSources = () => orig().sort((a, b) => b.size - a.size).slice(0, n)
}
await indexer.runFull()
const total = Date.now() - t0
const q = (sql: string) => store.db.prepare(sql).all()
console.log(`полный проход: ${(total / 1000).toFixed(1)} с`)
console.log(indexer.status())
console.log('сессии по источнику', q('SELECT source, count(*) AS n FROM session GROUP BY source'))
console.log('сообщения по видам', q('SELECT kind, count(*) AS n FROM msg GROUP BY kind ORDER BY n DESC'))
console.log('уникальных ответов ассистента (message.id)', q('SELECT count(*) AS n FROM usage'))
console.log('субагенты', q('SELECT count(*) AS n, count(file_id) AS with_file FROM subagent'))
store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
console.log(`размер базы: ${(statSync(dbPath).size / 1e6).toFixed(0)} МБ`)
store.close()

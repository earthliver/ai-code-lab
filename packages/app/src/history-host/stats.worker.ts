// Поток статистики утилиты истории: своё соединение с index.db только для чтения (WAL — читает, пока индексатор пишет),
// тяжёлые свёртки не задерживают поиск и индексацию в основном потоке утилиты.
import { parentPort, workerData } from 'node:worker_threads'
import { DatabaseSync } from 'node:sqlite'
import { registerStatsFunctions, runStats } from '@efpat/history'
import type { StatsRequest } from '@efpat/shared/stats'

const db = new DatabaseSync((workerData as { path: string }).path, { readOnly: true })
db.exec('PRAGMA busy_timeout = 5000')
registerStatsFunctions(db)

parentPort!.on('message', (m: { id: number; req: StatsRequest }) => {
  try {
    parentPort!.postMessage({ id: m.id, result: runStats(db, m.req) })
  } catch (e) {
    parentPort!.postMessage({ id: m.id, error: (e as Error).message })
  }
})

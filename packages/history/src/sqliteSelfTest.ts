import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'

export interface SqliteSelfTest {
  sqliteVersion: string
  unicode61Cyrillic: boolean
  caseFold: boolean
  prefix: boolean
  trigramSubstring: boolean
  contentlessDelete: boolean
  wal: boolean
  error?: string
}

/**
 * Проба S1: всё, что нужно индексу истории от встроенного SQLite.
 * Пишет файл `selftest.db` в указанной папке (WAL), возвращает результаты по пунктам.
 */
export function sqliteSelfTest(dir: string): SqliteSelfTest {
  const res: SqliteSelfTest = {
    sqliteVersion: '',
    unicode61Cyrillic: false,
    caseFold: false,
    prefix: false,
    trigramSubstring: false,
    contentlessDelete: false,
    wal: false,
  }
  let db: DatabaseSync | undefined
  try {
    db = new DatabaseSync(join(dir, 'selftest.db'))
    res.wal = String((db.prepare('PRAGMA journal_mode=WAL').get() as { journal_mode: string }).journal_mode) === 'wal'
    res.sqliteVersion = String((db.prepare('select sqlite_version() v').get() as { v: string }).v)
    db.exec(`DROP TABLE IF EXISTS t_uni; DROP TABLE IF EXISTS t_tri;
      CREATE VIRTUAL TABLE t_uni USING fts5(text, content='', contentless_delete=1, tokenize='unicode61 remove_diacritics 2', prefix='2 3');
      CREATE VIRTUAL TABLE t_tri USING fts5(text, content='', contentless_delete=1, tokenize='trigram remove_diacritics 1');`)
    // кириллица в проверке — нарочно: проверяется FTS на русском тексте
    const text = 'ОТЧЁТ по прошлым запросам: mergeBoards и поиск' // i18n-ignore
    db.prepare('INSERT INTO t_uni(rowid, text) VALUES (1, ?)').run(text)
    db.prepare('INSERT INTO t_tri(rowid, text) VALUES (1, ?)').run(text)
    const uni = (q: string) => db!.prepare('SELECT rowid FROM t_uni WHERE t_uni MATCH ?').all(q).length > 0
    res.unicode61Cyrillic = uni('прошлым') // i18n-ignore
    res.caseFold = uni('отчет') // i18n-ignore
    res.prefix = uni('запрос*') // i18n-ignore
    res.trigramSubstring = db.prepare('SELECT rowid FROM t_tri WHERE t_tri MATCH ?').all('"Board"').length > 0
    db.prepare('DELETE FROM t_uni WHERE rowid = 1').run()
    res.contentlessDelete = !uni('прошлым') // i18n-ignore
  } catch (err) {
    res.error = (err as Error).message
  } finally {
    db?.close()
  }
  return res
}

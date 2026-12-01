import { DatabaseSync } from 'node:sqlite'
import type { SavedSearch } from '@efpat/shared/history'

export type { SavedSearch }
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

/**
 * user.db — то, что пользователь добавил сам: переименования, заметки, звёзды, теги, сохранённые поиски,
 * история поиска. Лежит в %APPDATA% (ценное), индекс пересобирается без потерь для неё.
 */
const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;
CREATE TABLE IF NOT EXISTS session_note (
  session TEXT PRIMARY KEY,
  title TEXT,
  note TEXT,
  starred INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS tag (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE
);
CREATE TABLE IF NOT EXISTS session_tag (
  session TEXT NOT NULL,
  tag_id INTEGER NOT NULL,
  PRIMARY KEY (session, tag_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS msg_star (
  session TEXT NOT NULL,
  uuid TEXT NOT NULL,
  block INTEGER NOT NULL,
  created_at INTEGER,
  PRIMARY KEY (session, uuid, block)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS saved_search (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  query TEXT NOT NULL,
  scope TEXT,
  created_at INTEGER
);
CREATE TABLE IF NOT EXISTS search_history (
  query TEXT PRIMARY KEY,
  ts INTEGER NOT NULL
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS plan_check (
  plan TEXT NOT NULL,
  item TEXT NOT NULL,
  checked INTEGER NOT NULL,
  PRIMARY KEY (plan, item)
) WITHOUT ROWID;
`

export interface SessionUserData {
  title: string | null
  note: string | null
  starred: boolean
  tags: string[]
}

export class UserStore {
  readonly db: DatabaseSync

  constructor(readonly path: string) {
    mkdirSync(dirname(path), { recursive: true })
    this.db = new DatabaseSync(path)
    this.db.exec(SCHEMA)
  }

  private upsertNote(session: string, set: string, value: string | number | null): void {
    this.db
      .prepare(`INSERT INTO session_note(session, ${set}, updated_at) VALUES (?, ?, ?) ON CONFLICT(session) DO UPDATE SET ${set} = excluded.${set}, updated_at = excluded.updated_at`)
      .run(session, value, Date.now())
  }

  rename(session: string, title: string | null): void {
    this.upsertNote(session, 'title', title?.trim() || null)
  }

  setNote(session: string, note: string | null): void {
    this.upsertNote(session, 'note', note?.trim() || null)
  }

  star(session: string, starred: boolean): void {
    this.upsertNote(session, 'starred', starred ? 1 : 0)
  }

  starMsg(session: string, uuid: string, block: number, starred: boolean): void {
    if (starred) this.db.prepare('INSERT OR IGNORE INTO msg_star(session, uuid, block, created_at) VALUES (?, ?, ?, ?)').run(session, uuid, block, Date.now())
    else this.db.prepare('DELETE FROM msg_star WHERE session = ? AND uuid = ? AND block = ?').run(session, uuid, block)
  }

  setTags(session: string, tags: string[]): void {
    const clean = [...new Set(tags.map((t) => t.trim()).filter(Boolean))]
    this.db.exec('BEGIN')
    try {
      this.db.prepare('DELETE FROM session_tag WHERE session = ?').run(session)
      for (const name of clean) {
        this.db.prepare('INSERT OR IGNORE INTO tag(name) VALUES (?)').run(name)
        const { id } = this.db.prepare('SELECT id FROM tag WHERE name = ?').get(name) as { id: number }
        this.db.prepare('INSERT OR IGNORE INTO session_tag(session, tag_id) VALUES (?, ?)').run(session, id)
      }
      this.db.prepare('DELETE FROM tag WHERE id NOT IN (SELECT tag_id FROM session_tag)').run()
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  allTags(): { name: string; count: number }[] {
    return this.db.prepare('SELECT t.name AS name, count(st.session) AS count FROM tag t LEFT JOIN session_tag st ON st.tag_id = t.id GROUP BY t.id ORDER BY t.name').all() as {
      name: string
      count: number
    }[]
  }

  /** Данные пользователя по списку сессий (для списков и результатов поиска). */
  forSessions(keys: string[]): Map<string, SessionUserData> {
    const out = new Map<string, SessionUserData>()
    if (!keys.length) return out
    const ph = keys.map(() => '?').join(',')
    for (const r of this.db.prepare(`SELECT session, title, note, starred FROM session_note WHERE session IN (${ph})`).all(...keys) as {
      session: string
      title: string | null
      note: string | null
      starred: number
    }[])
      out.set(r.session, { title: r.title, note: r.note, starred: !!r.starred, tags: [] })
    for (const r of this.db
      .prepare(`SELECT st.session AS session, t.name AS name FROM session_tag st JOIN tag t ON t.id = st.tag_id WHERE st.session IN (${ph}) ORDER BY t.name`)
      .all(...keys) as { session: string; name: string }[]) {
      const d = out.get(r.session) ?? { title: null, note: null, starred: false, tags: [] }
      d.tags.push(r.name)
      out.set(r.session, d)
    }
    return out
  }

  /**
   * Ручные отметки пунктов плана (панель «Агент»). Здесь только явные решения пользователя —
   * всё остальное каждый раз решает улика. Файл плана не трогаем: его ведёт Claude.
   */
  planOverrides(plan: string): Map<string, 'done' | 'open'> {
    const rows = this.db.prepare('SELECT item, checked FROM plan_check WHERE plan = ?').all(plan.toLowerCase()) as { item: string; checked: number }[]
    return new Map(rows.map((r) => [r.item, r.checked ? 'done' : 'open']))
  }

  setPlanChecks(plan: string, changes: { key: string; value?: 'done' | 'open' }[], reset = false): void {
    const p = plan.toLowerCase()
    this.db.exec('BEGIN')
    try {
      if (reset) this.db.prepare('DELETE FROM plan_check WHERE plan = ?').run(p)
      for (const c of changes) {
        if (c.value === undefined) this.db.prepare('DELETE FROM plan_check WHERE plan = ? AND item = ?').run(p, c.key)
        else this.db.prepare('INSERT OR REPLACE INTO plan_check(plan, item, checked) VALUES (?, ?, ?)').run(p, c.key, c.value === 'done' ? 1 : 0)
      }
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  starredMsgs(session: string): Set<string> {
    const rows = this.db.prepare('SELECT uuid, block FROM msg_star WHERE session = ?').all(session) as { uuid: string; block: number }[]
    return new Set(rows.map((r) => `${r.uuid}:${r.block}`))
  }

  savedSearches(): SavedSearch[] {
    return (this.db.prepare('SELECT id, name, query, scope, created_at FROM saved_search ORDER BY name').all() as {
      id: number
      name: string
      query: string
      scope: string | null
      created_at: number
    }[]).map((r) => ({ id: r.id, name: r.name, query: r.query, scope: r.scope, createdAt: r.created_at }))
  }

  saveSearch(name: string, query: string, scope: string | null): number {
    const r = this.db.prepare('INSERT INTO saved_search(name, query, scope, created_at) VALUES (?, ?, ?, ?)').run(name.trim(), query, scope, Date.now())
    return Number(r.lastInsertRowid)
  }

  deleteSearch(id: number): void {
    this.db.prepare('DELETE FROM saved_search WHERE id = ?').run(id)
  }

  rememberQuery(query: string): void {
    const q = query.trim()
    if (!q) return
    this.db.prepare('INSERT INTO search_history(query, ts) VALUES (?, ?) ON CONFLICT(query) DO UPDATE SET ts = excluded.ts').run(q, Date.now())
    this.db.prepare('DELETE FROM search_history WHERE query NOT IN (SELECT query FROM search_history ORDER BY ts DESC LIMIT 200)').run()
  }

  recentQueries(limit = 30): string[] {
    return (this.db.prepare('SELECT query FROM search_history ORDER BY ts DESC LIMIT ?').all(limit) as { query: string }[]).map((r) => r.query)
  }

  close(): void {
    this.db.close()
  }
}

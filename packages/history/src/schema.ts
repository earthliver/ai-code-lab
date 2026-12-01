/**
 * Схема index.db — пересобираемый индекс: при смене SCHEMA_VERSION файл удаляется и строится заново
 * (заметки пользователя живут в user.db и не теряются). Полнотекстовые таблицы текст не хранят:
 * он лежит в msg.body (обрезанный) и в исходном журнале (полный, по смещению).
 */
export const SCHEMA_VERSION = 3

export const PRAGMAS = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA temp_store = MEMORY;
PRAGMA cache_size = -65536;
PRAGMA mmap_size = 268435456;
PRAGMA busy_timeout = 5000;
`

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS source_file (
  id INTEGER PRIMARY KEY,
  path TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  session TEXT,
  agent_id TEXT NOT NULL DEFAULT '',
  size INTEGER NOT NULL DEFAULT 0,
  mtime INTEGER NOT NULL DEFAULT 0,
  offset INTEGER NOT NULL DEFAULT 0,
  head_hash TEXT,
  head_len INTEGER NOT NULL DEFAULT 0,
  parser_version INTEGER NOT NULL DEFAULT 0,
  seq INTEGER NOT NULL DEFAULT 0,
  error TEXT
);

CREATE TABLE IF NOT EXISTS session (
  key TEXT PRIMARY KEY,
  native_id TEXT,
  source TEXT NOT NULL,
  history_only INTEGER NOT NULL DEFAULT 0,
  project TEXT,
  cwd TEXT,
  title TEXT,
  custom_title TEXT,
  ai_title TEXT,
  first_prompt TEXT,
  last_prompt TEXT,
  slug TEXT,
  started_at INTEGER,
  updated_at INTEGER,
  version TEXT,
  entrypoint TEXT,
  branch TEXT,
  models TEXT,
  n_prompts INTEGER NOT NULL DEFAULT 0,
  n_answers INTEGER NOT NULL DEFAULT 0,
  n_tools INTEGER NOT NULL DEFAULT 0,
  n_subagents INTEGER NOT NULL DEFAULT 0,
  n_errors INTEGER NOT NULL DEFAULT 0,
  n_interrupts INTEGER NOT NULL DEFAULT 0,
  n_compactions INTEGER NOT NULL DEFAULT 0,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  tokens_cache_read INTEGER NOT NULL DEFAULT 0,
  tokens_cache_write INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL,
  pr_url TEXT,
  plan_path TEXT,
  skills TEXT,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  file_id INTEGER,
  indexed INTEGER NOT NULL DEFAULT 0,
  account TEXT
);
CREATE INDEX IF NOT EXISTS session_updated ON session(updated_at DESC);
CREATE INDEX IF NOT EXISTS session_project ON session(project);

CREATE TABLE IF NOT EXISTS msg (
  id INTEGER PRIMARY KEY,
  session TEXT NOT NULL,
  agent_id TEXT NOT NULL DEFAULT '',
  seq INTEGER NOT NULL,
  uuid TEXT NOT NULL,
  block INTEGER NOT NULL,
  kind TEXT NOT NULL,
  ts INTEGER NOT NULL,
  model TEXT,
  tool TEXT,
  ref TEXT,
  flags INTEGER NOT NULL DEFAULT 0,
  body TEXT NOT NULL,
  data TEXT,
  file_id INTEGER,
  byte_off INTEGER,
  byte_len INTEGER,
  UNIQUE (session, agent_id, uuid, block)
);
CREATE INDEX IF NOT EXISTS msg_order ON msg(session, agent_id, seq, block);
CREATE INDEX IF NOT EXISTS msg_kind_ts ON msg(kind, ts DESC);
CREATE INDEX IF NOT EXISTS msg_ts ON msg(ts DESC);
CREATE INDEX IF NOT EXISTS msg_file ON msg(file_id);

CREATE TABLE IF NOT EXISTS usage (
  session TEXT NOT NULL,
  message_id TEXT NOT NULL,
  ts INTEGER NOT NULL DEFAULT 0,
  agent_id TEXT NOT NULL DEFAULT '',
  model TEXT,
  input INTEGER NOT NULL DEFAULT 0,
  output INTEGER NOT NULL DEFAULT 0,
  cache_read INTEGER NOT NULL DEFAULT 0,
  cache_write INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (session, message_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS usage_ts ON usage(ts);

CREATE TABLE IF NOT EXISTS file_touch (
  session TEXT NOT NULL,
  path TEXT NOT NULL,
  tool TEXT NOT NULL,
  first_ts INTEGER NOT NULL,
  last_ts INTEGER NOT NULL,
  n INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (session, path, tool)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS file_touch_path ON file_touch(path);

CREATE TABLE IF NOT EXISTS subagent (
  session TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  tool_use_id TEXT,
  agent_type TEXT,
  description TEXT,
  model TEXT,
  workflow TEXT,
  status TEXT,
  summary TEXT,
  started_at INTEGER,
  ended_at INTEGER,
  file_id INTEGER,
  PRIMARY KEY (session, agent_id)
) WITHOUT ROWID;

CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(
  text, stems, extra,
  content = '', contentless_delete = 1,
  tokenize = 'unicode61 remove_diacritics 2'
);
CREATE VIRTUAL TABLE IF NOT EXISTS fts_tri USING fts5(
  text, content = '', contentless_delete = 1, tokenize = 'trigram'
);
`

/** Виды, у которых индексируются основы слов (морфология) и подстроки (trigram). */
export const STEM_KINDS = new Set([
  'title',
  'prompt',
  'queued_prompt',
  'user_choice',
  'answer',
  'thinking',
  'compact_summary',
  'subagent_prompt',
  'subagent_answer',
  'plan',
  'system',
])
export const TRIGRAM_KINDS = new Set([...STEM_KINDS, 'tool_call', 'command', 'bash'])

-- 競媒廣編雷達 D1 結構
CREATE TABLE IF NOT EXISTS articles (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  url TEXT NOT NULL,
  title TEXT,
  author TEXT,
  author_url TEXT,
  date TEXT,
  summary TEXT,
  badge TEXT,
  zone INTEGER DEFAULT 0,
  body_marks TEXT DEFAULT '[]',
  verdict TEXT NOT NULL,
  score INTEGER DEFAULT 0,
  reasons TEXT DEFAULT '[]',
  industries TEXT DEFAULT '[]',
  clients TEXT DEFAULT '[]',
  pending_author TEXT,
  kept INTEGER DEFAULT 0,
  first_seen TEXT NOT NULL,
  fetched_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_articles_kept_date ON articles (kept, date);
CREATE INDEX IF NOT EXISTS idx_articles_first_seen ON articles (first_seen);
CREATE INDEX IF NOT EXISTS idx_articles_author ON articles (author);
CREATE INDEX IF NOT EXISTS idx_articles_pending ON articles (pending_author);

CREATE TABLE IF NOT EXISTS authors (
  name TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('journalist', 'sponsored', 'auto')),
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS saved (
  id TEXT PRIMARY KEY,
  saved_at TEXT NOT NULL,
  snapshot TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day TEXT NOT NULL,
  source TEXT NOT NULL,
  stage TEXT NOT NULL,
  at TEXT NOT NULL,
  stats TEXT DEFAULT '{}',
  warnings TEXT DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS idx_runs_day ON runs (day);

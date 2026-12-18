-- 精準搜尋與人工更正（2026-12-18）
-- 全文索引：中文雙字切詞（「全聯福利」→ 全聯 聯福 福利），英數用小寫單字，兩個字的企業名也查得到。
-- 內容由程式在寫入文章時產生（src/core/search.js）。rowid 由文章 id 雜湊而來，更新時用 rowid 刪舊列，不必掃全表。
-- 部署後第一次搜尋會自動排一次全庫重判補齊舊文章的索引。
CREATE VIRTUAL TABLE IF NOT EXISTS articles_fts USING fts5(id UNINDEXED, terms, tokenize = 'unicode61 remove_diacritics 0');

-- 索引內容的雜湊：重判時內容沒變就不重寫索引，省下 D1 每日寫入額度
ALTER TABLE articles ADD COLUMN fts_hash TEXT;
CREATE INDEX IF NOT EXISTS idx_articles_verdict ON articles (verdict);

-- 人工更正：判定與廣告主。永久保留，掃描與全庫重判都會沿用；有更正的文章不會被定期清除
CREATE TABLE IF NOT EXISTS overrides (
  article_id TEXT PRIMARY KEY,
  verdict TEXT CHECK (verdict IS NULL OR verdict IN ('sponsored', 'exec', 'suspect', 'editorial')),
  advertiser TEXT,
  note TEXT,
  by_user TEXT NOT NULL,
  at TEXT NOT NULL
);

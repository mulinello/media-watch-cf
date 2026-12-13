-- 廣告主帳本：每篇確定廣編／高層專訪對應的企業。文章 45 天後會刪除，帳本永久保留，
-- 才看得出新進、換媒體、停投與年度檔期。一列約 200 bytes，一年約 1 萬列。
CREATE TABLE IF NOT EXISTS ledger (
  article_id TEXT NOT NULL,
  advertiser TEXT NOT NULL,
  is_client INTEGER NOT NULL DEFAULT 0,
  industry TEXT,
  source TEXT NOT NULL,
  verdict TEXT NOT NULL,
  month TEXT NOT NULL,
  date TEXT,
  title TEXT,
  url TEXT,
  PRIMARY KEY (article_id, advertiser)
);
CREATE INDEX IF NOT EXISTS idx_ledger_advertiser ON ledger (advertiser);
CREATE INDEX IF NOT EXISTS idx_ledger_month ON ledger (month);

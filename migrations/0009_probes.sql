-- 編號探測待補清單（商周 /indep/、天下文章編號）：游標以下沒抓到的編號在這裡回頭重探，30 天後仍沒有才放棄（status = 'gone'）
CREATE TABLE IF NOT EXISTS probes (
  source TEXT NOT NULL,
  pid INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', -- pending 待重探／found 已找到／gone 放棄（列為一直抓不到）
  first_seen TEXT NOT NULL,
  next_at TEXT NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0,  -- 落空次數
  leases INTEGER NOT NULL DEFAULT 0, -- 排進抓取的次數（含失敗、被中斷）
  last_at TEXT,
  PRIMARY KEY (source, pid)
);
CREATE INDEX IF NOT EXISTS probes_due ON probes (source, status, next_at);

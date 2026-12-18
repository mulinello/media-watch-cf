-- 產業雷達：官方與新聞來源的每日蒐集與摘要。欄位對齊 Nomo 戰情室每則情報的格式：
-- Topic、重要性、原始來源、已知事實、來源證據、分析推論、提案切角、拜訪可問。
-- 一列約 2 KB（摘要完成後清掉 excerpt），保留 180 天約 1 萬列以內。
CREATE TABLE IF NOT EXISTS radar_items (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,
  source_name TEXT NOT NULL,
  source_kind TEXT NOT NULL,          -- official（機構官方）／gov（政府）／news（媒體）
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  date TEXT,                          -- 發布日期 YYYY-MM-DD
  event_date TEXT,                    -- 活動／重要日期
  industry TEXT,                      -- 九產業之一，或空字串
  type TEXT NOT NULL DEFAULT '官方消息', -- 官方消息／新聞／活動／Campaign
  verdict TEXT NOT NULL DEFAULT '待確認', -- 已確認／一般報導／待確認
  importance TEXT NOT NULL DEFAULT '一般', -- 高／一般
  topic TEXT DEFAULT '',
  clients TEXT DEFAULT '[]',          -- 規則比對到的客戶（不由 AI 產生）
  facts TEXT DEFAULT '',
  evidence TEXT DEFAULT '',
  inference TEXT DEFAULT '',
  angle TEXT DEFAULT '',
  questions TEXT DEFAULT '[]',
  excerpt TEXT DEFAULT '',            -- 送摘要前的內文節錄，摘要完成後清空
  ai_status TEXT NOT NULL DEFAULT 'pending', -- pending／done／skipped／failed
  ai_model TEXT DEFAULT '',
  first_seen TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_radar_date ON radar_items (date);
CREATE INDEX IF NOT EXISTS idx_radar_industry_date ON radar_items (industry, date);
CREATE INDEX IF NOT EXISTS idx_radar_source ON radar_items (source_id, date);
CREATE INDEX IF NOT EXISTS idx_radar_ai ON radar_items (ai_status);

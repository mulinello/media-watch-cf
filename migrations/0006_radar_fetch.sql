-- 產業雷達：文章頁抓取狀態與重試次數、摘要重試次數（Codex 復核 #16）。
-- fetch_status：ok（讀到文章頁）／retry（暫時性錯誤，下次蒐集再抓）／failed（4xx 或重試用完，只有列表標題）
ALTER TABLE radar_items ADD COLUMN fetch_status TEXT NOT NULL DEFAULT 'ok';
ALTER TABLE radar_items ADD COLUMN fetch_tries INTEGER NOT NULL DEFAULT 0;
ALTER TABLE radar_items ADD COLUMN ai_tries INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_radar_fetch ON radar_items (fetch_status);

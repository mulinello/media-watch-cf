-- 產業雷達：文章頁抓取狀態與重試次數、摘要重試次數（Codex 復核 #16）。
-- fetch_status：ok（讀到文章頁）／retry（暫時性錯誤，下次蒐集再抓，最多 3 次）／failed（4xx 或重試用完）／robots（robots.txt 不允許）／
-- blocked（403、429、挑戰頁）／skip（無關、太舊或日期不合理，畫面不顯示，只為了不再重抓）。failed、robots、blocked 只有列表標題。
ALTER TABLE radar_items ADD COLUMN fetch_status TEXT NOT NULL DEFAULT 'ok';
ALTER TABLE radar_items ADD COLUMN fetch_tries INTEGER NOT NULL DEFAULT 0;
ALTER TABLE radar_items ADD COLUMN ai_tries INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_radar_fetch ON radar_items (fetch_status);
-- 0006 之前的列：沒有內文也沒有成功摘要的，當作上次沒讀到文章頁，標 retry 並改待確認，下次蒐集再抓
UPDATE radar_items SET fetch_status = 'retry', verdict = '待確認' WHERE ai_status <> 'done' AND (excerpt IS NULL OR excerpt = '');

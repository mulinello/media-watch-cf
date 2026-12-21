-- 商周 /indep/ 游標曾被首頁上另一個系列的編號（focus/indep/6025142）推到 6025142，之後每天探測 6025143 以後全部落空。
-- 拉回主系列已收錄的最大編號 1008342（2026-12-18）；之後由抓取結果推進，跳太遠的編號不再推游標（probe.maxJump）。
UPDATE state SET value = '{"id":1008342}', updated_at = '2026-12-21T05:20:00Z'
  WHERE key = 'cursor:bw-indep' AND CAST(json_extract(value, '$.id') AS INTEGER) > 2000000;
-- 回補商周的起點同樣拉回，並恢復執行（只在 backfill.hours 時段讀取）
UPDATE state SET value = json_set(value, '$.next', 1008342, '$.status', 'stopped', '$.note', '起點修正，待重新啟動')
  WHERE key = 'backfill:bw' AND CAST(json_extract(value, '$.next') AS INTEGER) > 2000000;

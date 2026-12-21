-- 官網文章頁 og:title 只有「 - E.SUN FHC」時，舊版把它當標題存進來。
-- 這些列改成 recheck：畫面不顯示，下次蒐集時重新抓文章頁並以列表標題補上。
UPDATE radar_items
SET fetch_status = 'recheck', fetch_tries = 0
WHERE substr(ltrim(title), 1, 1) IN ('-', '–', '—', '|', '｜', ':', '：', '·', '•');

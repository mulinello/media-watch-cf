-- 風傳媒歷年品牌專輯存檔（無日期、在 campaignBaseline 前看到的專區項目）：判廣編但不進帳本，搜尋與摘要預設隱藏
ALTER TABLE articles ADD COLUMN archive INTEGER NOT NULL DEFAULT 0;

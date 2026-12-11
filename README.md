# 競媒廣編雷達（Cloudflare 版）

每天掃描風傳媒、今周刊、商業周刊、天下雜誌、財訊的新文章，判定廣編稿，推 LINE 日報。全部跑在 Cloudflare Workers 免費方案，不需要地端機器，也不用 Firecrawl。

- 架構與給 AI 的接手說明：[AGENTS.md](AGENTS.md)
- 免費額度評估、被擋風險、後台評估、安全設計：[docs/評估與待驗證.md](docs/評估與待驗證.md)

## 第一次部署（Cloudflare 後台操作，約 15 分鐘）

1. 登入 Cloudflare，左側選 Workers & Pages，按 Create，選 Import a repository，連結 GitHub 並選這個 repo。
2. 建置設定：
   - Build command：留空
   - Deploy command：`npm run deploy`
   - Root directory：`/`
3. 按 Deploy。部署腳本會自動建立 D1 資料庫 `media-watch`、佇列 `media-watch-jobs`，並套用資料表。若建置紀錄出現權限錯誤，到 Storage & Databases 手動建立同名的 D1 與 Queue 後再按一次 Retry deployment。
4. 設定登入保護（擇一，建議兩個都設）：
   - Cloudflare Access：Worker → Settings → Domains & Routes → workers.dev 那一列選 Enable Cloudflare Access，允許你的 email。啟用後畫面會顯示 AUD 與團隊網域（`xxx.cloudflareaccess.com`），填到 Worker 的 Settings → Variables：`ACCESS_AUD`、`ACCESS_TEAM_DOMAIN`。程式會驗證 Access 的簽章，不只看標頭。
   - ADMIN_TOKEN：Worker → Settings → Variables and Secrets → 新增 Secret `ADMIN_TOKEN`，內容為 32 字元以上的亂數。給 AI 助理或排程工具呼叫 API 用。
5. LINE 推播（選用）：新增 Secret `LINE_CHANNEL_TOKEN` 與 `LINE_USER_ID`。
6. 第一次掃描：開儀表板按「立即掃描」，約 10 分鐘後重新整理；或等隔天 09:00 自動執行。

之後每次 push 到 main，Cloudflare 會自動重新部署。

## 日常使用

| 網址 | 用途 |
|---|---|
| `/` | 儀表板：監控、已收藏、作者名冊、客戶名單、執行紀錄 |
| `GET /api/summary` | 給 AI 讀的精簡摘要（50 行以內） |
| `GET /api/runs` | 近 14 天每家每階段的執行紀錄與警告 |

AI 助理查詢現況時用：

```bash
curl -s -H "Authorization: Bearer $ADMIN_TOKEN" https://<worker 網址>/api/summary
```

## 調整參數

`config/settings.json` 是預設值。正式環境要臨時調整，可寫入 D1 覆寫（只需寫要改的欄位）：

```bash
npx wrangler d1 execute media-watch --remote --command \
  "INSERT INTO state (key,value,updated_at) VALUES ('settings','{\"chunkSize\":6}',datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
```

## 開發

```bash
npm ci
npm test && npm run lint && npm run e2e
```

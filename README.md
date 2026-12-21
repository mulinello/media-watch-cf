# 競媒廣編雷達（Cloudflare 版）

每天掃描風傳媒、今周刊、商業周刊、天下雜誌、財訊的新文章，判定廣編稿，推 LINE 日報。全部跑在 Cloudflare Workers 免費方案，不需要地端機器，也不用 Firecrawl。

- 架構與給 AI 的接手說明：[AGENTS.md](AGENTS.md)
- 免費額度評估、被擋風險、後台評估、安全設計：[docs/評估與待驗證.md](docs/評估與待驗證.md)
- 版本紀錄：[CHANGELOG.md](CHANGELOG.md)（改 `package.json` 版本號並合併到 main，會自動建立標籤與 Release）

## 第一次部署（Cloudflare 後台操作，約 15 分鐘）

1. 登入 Cloudflare，左側選 Workers & Pages，按 Create，選 Import a repository，連結 GitHub 並選這個 repo。
2. 建置設定：
   - Build command：留空
   - Deploy command：`npm run deploy`
   - Root directory：`/`
3. 按 Deploy。部署腳本會自動建立 D1 資料庫 `media-watch`、佇列 `media-watch-jobs`，並套用資料表。若建置紀錄出現權限錯誤，到 Storage & Databases 手動建立同名的 D1 與 Queue 後再按一次 Retry deployment。
4. 設定 Google 帳號登入（儀表板沒設好前一律回 503，看不到任何資料）：
   1. Cloudflare 後台 Zero Trust → Settings → Team name and domain，記下團隊名稱（`<team>.cloudflareaccess.com`）。
   2. [Google Cloud Console](https://console.cloud.google.com/) 開一個專案 → APIs & Services → Credentials → 設定 OAuth 同意畫面 → Create OAuth client，類型 Web application。
      - Authorized JavaScript origins：`https://<team>.cloudflareaccess.com`
      - Authorized redirect URIs：`https://<team>.cloudflareaccess.com/cdn-cgi/access/callback`
   3. Zero Trust → Integrations → Identity providers → Add new identity provider → Google，貼上 Client ID 與 Client secret，存檔後按 Test 確認。
   4. Worker → Settings → Domains & Routes → workers.dev 那一列選 Enable Cloudflare Access。到 Zero Trust → Access → Applications 找到這個應用程式：Login methods 只勾 Google；Policy 設 Include → Emails（或 Emails ending in `@公司網域`）。
   5. 在應用程式頁面複製 Application Audience (AUD) Tag。Worker → Settings → Variables 新增：
      - `ACCESS_TEAM_DOMAIN`：`<team>.cloudflareaccess.com`，寫進 `wrangler.jsonc` 的 vars（後台設的會被部署覆蓋）
      - `ACCESS_AUD`：剛才的 AUD，同樣寫進 `wrangler.jsonc` 的 vars（已填）
      - `ADMIN_EMAILS`：系統擁有者（永遠是系統管理員），寫在 `wrangler.jsonc` 的 vars。
      - 其他同仁：系統管理員在儀表板「管理 → 帳號」新增，指定角色（系統管理員、總經理、副總經理、業務）與部門，不必改程式；總經理、副總經理也能在同一頁新增業務（副總經理限本部門）。示範資料：migration 0003 建了 Nomo（真實）、葉陶聖與郭燕蓉（email 待補的佔位帳號）與幾個 @example.com 示範帳號，正式使用前在帳號頁停用示範帳號。Access 政策也要允許他們的 Google 帳號，否則到不了登入後的畫面。
      - `ALLOWED_EMAILS` 是舊名單，名單上的人第一次登入時自動建成業務，之後以帳號頁為準。
   程式會自己驗證 Access 的簽章與 email，不只看標頭；Access 設錯時是擋下而不是放行。
   - ADMIN_TOKEN（選填）：給排程工具或 AI 助理呼叫 `/api/*`，Secret 內容為 32 字元以上的亂數。只能呼叫 API，不能開儀表板。
5. LINE 推播（選用）：新增 Secret `LINE_CHANNEL_TOKEN` 與 `LINE_USER_ID`。
   Slack 與 Email 每日摘要（選用，台北 12:00 與日報同時送；沒有新廣編、重點客戶新聞與警示時不送）。以下都設成 Worker 的 Secret（Settings → Variables and Secrets → Add → Type 選 Secret），沒設的管道自動略過：
   - `SLACK_WEBHOOK_URL`：Slack App 的 Incoming Webhook 網址（https://hooks.slack.com/services/…），決定送到哪個頻道。
   - `RESEND_API_KEY`：Resend 的 API 金鑰（權限選 Sending access）。寄件人在 `config/settings.json` 的 `notify.email.from`，網域要先在 Resend 驗證。
   - `NOTIFY_EMAIL_TO`：收件人，多人用逗號分隔（最多 10 位）。
   設好後到儀表板「管理 → 執行紀錄」按「測試通知」，Slack 與 Email 各送一封測試摘要（10 分鐘限一次）。
6. 第一次掃描：開儀表板按「立即掃描」，約 10 分鐘後重新整理；或等隔天 09:00 自動執行。

之後每次 push 到 main，Cloudflare 會自動重新部署。

### 上線防護

- 部署前必過檢查：`npm run deploy` 先跑 `scripts/predeploy.mjs`（lint＋單元測試），沒過就停止，不套遷移、不部署，正式站維持原版本。Workers Builds 的建置紀錄會顯示失敗原因，GitHub 上該 commit 的「Workers Builds」檢查呈紅色。
- main 分支保護：設定檔在 `.github/branch-protection.json`。所有變更都要走 PR，GitHub Actions「代碼檢核」的 `check` 通過才能合併，管理員也不例外；禁止 force push 與刪除 main。不要求審核人數，也不要求分支先追上 main，並行的 PR 可以各自合併。repo 管理員可用以下指令套用或重設：

  ```bash
  gh api -X PUT repos/<owner>/<repo>/branches/main/protection --input .github/branch-protection.json
  ```

  或在 GitHub repo 的 Settings → Branches → Add branch protection rule，Branch name pattern 填 `main`，勾 Require a pull request before merging（Required approvals 設 0）、Require status checks to pass（搜尋並加入 `check`）、Do not allow bypassing the above settings。

## 日常使用

| 網址 | 用途 |
|---|---|
| `/` | 儀表板（需 Google 登入）：今日待辦、監控、作者名冊、客戶名單、已收藏、執行紀錄 |
| `GET /api/summary` | 給 AI 讀的精簡摘要（50 行以內） |
| `GET /api/runs` | 近 14 天每家每階段的執行紀錄與警告 |
| `GET /api/advertisers` | 廣告主帳本：每家企業的篇數、媒體分布、新進／換媒體／停投／名單外 |
| `GET /api/advertiser?name=` | 某家企業的歷次廣編（含已過 45 天的） |
| `GET`／`POST /api/reclassify` | 全庫重判的狀態／啟動（客戶名單存檔時自動啟動） |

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

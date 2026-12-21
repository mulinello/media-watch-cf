# 給接手的 AI 助理與工程師

這份是競媒廣編雷達 Cloudflare 版的工作說明。Claude、Codex、Cursor 或其他工具接手時，先讀這份，不必讀整個 repo。

## 這個系統做什麼

每天 09:00（台北）掃描五家競爭媒體（風傳媒、今周刊、商業周刊、天下雜誌、財訊）新出現的文章，判定是否為廣編稿，結果存在 D1，12:00 推 LINE 日報。儀表板在同一個 Worker 上，用來看結果、歸類作者、維護客戶名單。

## 架構

```
cron 01:00 UTC ─► 佇列 discover（每家一則）─► sources/*.discover() 找新網址
                                           └► 已在 D1 的略過，其餘切塊送 fetch
佇列 fetch ─► sources/*.fetch() 讀到作者欄；作者不認得才續讀內文 ─► classify() ─► D1 articles＋ledger（廣告主帳本）
佇列 reclassify ─► 每批 25 篇全庫重判（客戶名單存檔或手動觸發）
cron 04:00 UTC ─► report.finalize()：自動歸類常見作者、清過期資料、日報、LINE、Slack 與 Email 摘要
cron 00:30 UTC ─► 產業雷達 radar-discover（每個來源一則）─► radar-fetch：讀文章頁、規則判定、Workers AI 摘要 ─► D1 radar_items；一小時後 radar-ai 在剩餘額度內補摘要
HTTP /api/* ─► auth.js（Cloudflare Access 或 ADMIN_TOKEN）─► index.js 路由
```

| 檔案 | 內容 |
|---|---|
| `src/core/classify.js` | 判定規則，純函式，改規則只動這裡和 `config/signals.json` |
| `src/core/parse.js` | HTML、JSON-LD、sitemap 解析 |
| `src/core/advertisers.js` | 廣告主歸戶與帳本訊號（新進、換媒體、停投、名單外）。一篇只歸一個廣告主，依序取：作者欄出資者（商周 Powered by、天下贊助稿作者、機構署名）、今周「XX 提供」、標題「X攜手」、顯眼的客戶、標題提到別名表名稱、標題「機構＋董事長＋人名」。同一家的不同寫法在 `config/advertisers.json` 別名表合併（台臺、大小寫、公司字尾不分）；「客戶名＋銀行／金控／證券…」歸客戶，其他後綴（新光保全）是另一家；個人姓名與媒體自辦活動不入帳 |
| `src/core/search.js` | 全文搜尋：中文雙字切詞、查詢語法（AND、OR、-排除、引號）、篩選條件轉 SQL。索引表 `articles_fts`（FTS5），rowid 由文章 id 雜湊，內容沒變不重寫 |
| `src/core/overrides.js` | 人工更正：判定與廣告主（`overrides` 表，永久保留），`judge()` 先跑規則再套更正，掃描與重判都沿用 |
| `src/sources/index.js` | 五家抓取策略；新增媒體在這裡加物件，並把網域加進 `allowedHosts` |
| `src/core/probes.js`、`src/probes.js` | 編號探測：重探時程與範圍（純函式）、待補清單（D1 `probes` 表，migration 0009）。商周 `cursor:bw-indep`、天下 `cursor:cw` 只記確認存在的最大編號 |
| `src/backfill.js` | 回補（`backfill.days`，2026-12-21 起 60 天、各家每日 100 個編號）：商周、天下、今周刊依編號往回讀，限時段、慢速、被擋即停；`/api/backfill`（管理員） |
| `src/net/http.js` | 對外請求：白名單、robots.txt、同站間隔、串流截斷、被擋即停 |
| `src/net/browser.js` | Browser Run，只用在 SPA 頁面，每日秒數有上限 |
| `src/pipeline.js` | 佇列流程與設定覆寫（D1 `state.settings` 可蓋過 `config/settings.json`） |
| `src/db.js` | D1 存取，全部參數綁定。`ledger` 表永久保存；一般報導 45 天刪除，廣編、專訪、疑似保留 `archiveDays`（三年），收藏與人工更正過的不刪 |
| `src/report.js` | 收尾、日報、`healthIssues()` 健康檢查（清單 0 篇、批次未完成、失敗率、連續無收錄） |
| `src/notify.js` | 每日摘要：Slack Incoming Webhook 與 Resend Email。內容＝當日新確定廣編與高層專訪（含廣告主）、近一天重點客戶的產業新聞、健康警示、儀表板連結；`buildDigest()` 純函式。webhook、金鑰、收件人只放 Secret（`SLACK_WEBHOOK_URL`、`RESEND_API_KEY`、`NOTIFY_EMAIL_TO`），不寫進 repo；沒設就略過。管理員可 `POST /api/notify/test` 送測試 |
| `src/radar/` | 產業雷達：`parse.js`（RSS、列表頁、文章頁）、`match.js`（客戶、產業、重要性，規則決定）、`ai.js`（Workers AI 摘要與保底）、`pipeline.js`、`api.js`（/api/radar/*）。來源、產業關鍵字、重點客戶、AI 上限在 `config/radar.json`，D1 `state.radar:settings` 可覆寫 |
| `src/auth.js`、`src/validate.js` | 存取控制與輸入驗證 |
| `public/` | 儀表板（純 JS 模組，無框架）。導覽六區與子頁在 `public/js/main.js` 的 `SECTIONS`，頁面模組動態載入，模組或端點未上線時顯示建置中。色彩字級只寫在 `tokens.css`；各分頁在 `public/js/views/`。設計檔在 Figma，節點對照與改稿規則見 `docs/設計檔對照.md` |

## 必守規則

1. 免費方案限制：每次執行 50 個外部請求、10 ms CPU。任何新功能都要經過佇列切塊，不可在一次執行裡迴圈抓整站。
2. 不偽裝、不繞過防護：不冒充 Googlebot 或 facebookexternalhit，不用代理 IP 輪替，不解驗證碼。遇到 403、429、挑戰頁就停止該來源當天的抓取。
3. 遵守 robots.txt。天下禁止 `/search`，所以不做站內搜尋。
4. 所有寫入儀表板的外來文字用 `textContent`，不可用 `innerHTML`。樣式不得硬寫色值；手機（≤767）表格改卡片，任何寬度不得橫向捲動；沒有後端端點的按鈕不放上畫面。
4-1. 儀表板只接受 Cloudflare Access（Google 登入）；不要為了方便加任何繞過登入的開關。本機開發用的 DEV_AUTH_EMAIL、DEV_ROLE（db／header，e2e 以 x-dev-email 切換角色）只在 DEV=1 且 localhost 生效。
4-2. 多人使用與權限（migration 0003）：角色由高到低為 admin（系統管理員，可多人）、gm（總經理，看全部）、vp（副總經理，綁部門，只看本部門業務）、sales（業務，只看自己）。後端每個端點用 `can(a, need)` 與 `scopeOf(a, db)` 檢查，前端 `public/js/me.js` 只決定按鈕要不要出現。帳號由系統管理員管理；總經理、副總經理也可在帳號頁新增與調整業務（副總經理限本部門）。`ADMIN_EMAILS` 裡的帳號永遠是系統管理員、不能被降級或停用。逐筆使用紀錄（`audit` 表，`/api/audit`）只有系統管理員看得到；筆記內容不得寫進紀錄。新增會被使用者觸發的端點時，GET 加到 `VIEW_ACTIONS`，寫入動作呼叫 `db.audit()`，並在 `public/js/views/usage-labels.js` 補中文名稱。客戶的分級與備註用 `clientAccess()`：副總經理以上全部，業務只限被指派的客戶。寫入與帳號管理端點不用帳號快取（`FRESH_PATHS`），停用立即生效。首頁會預載的資料 API 不放進 `VIEW_ACTIONS`，改由頁面呼叫 `POST /api/event {page}` 記一次。提案拖放用 `POST /api/proposals/status {id, status, updated_at}`，版本不符回 409。
4-3. 禁止爬蟲：`/robots.txt` 回 `Disallow: /`，所有回應帶 `X-Robots-Tag: noindex`；不要拿掉。
4-4. 統計口徑（2026-12-21 復核）：風傳媒廣編專區只認 events.storm.mg 與 storm.mg/special；無日期且在 `campaignBaseline` 前看到的專區項目是歷年存檔，判廣編但不進帳本，並記 `articles.archive=1`（migration 0008），搜尋與 /api/summary 預設不列（搜尋勾「含風傳媒歷年專輯存檔」才出現）。今周刊廣編的出資者讀文章頁「XX 提供」欄（`articles.sponsor`，'-'＝讀過沒有），舊文章由 discover 每日補讀 `sponsorBackfill` 篇。整傳署名但標了「XX 提供」（可能是新聞稿轉發）或提供者欄還沒讀過的，判疑似、不進帳本；確定廣編只留讀過且沒有提供者，或標題摘要內文另有廣編字樣的（內文裡的整傳署名行本身不算）。只靠作者是機構名、沒有官方標示或其他廣編字樣的，判疑似。規則判出的高層專訪不進帳本與統計（多為記者新聞），只有人工更正為高層專訪的才算。統計的「檔數」＝同一廣告主相隔 21 天內算一檔。
4-5. 編號探測與回補（2026-12-21）：游標只在抓到文章後前進（`recordProbes`），探測落空、逾時、被擋、額度用完都不推進；游標以下沒抓到的編號進 `probes` 待補清單，依 `probe.retryDays`（1、2、3、5、7、10、14、21、30 天）回頭重探，到期時已收錄的直接標找到、不發請求；排進抓取即借出一天，失敗或被平台中斷隔天自動再排。30 天後仍沒有的標 gone，列在 `GET /api/backfill` 的 `probes.gone`，供人工用瀏覽器核對（不做成排程依賴）。不要再加回「discover 直接把游標推到首頁最大編號」或「落後就只探最新幾篇、其餘丟掉」的寫法。回補（60 天，Stephen 指定，更早的不補）設定在 `settings.backfill`：只在 `hours` 時段（台北）跑，每步 `perStep` 篇、步間隨機 `stepGapSeconds`、同站間隔 `minIntervalMs`，每日 `perDay` 上限；遇 403、429、挑戰頁就停這家當天並記 `blocks`，累計 `maxBlocks` 次整個停止等管理員；`inflight` 沒清代表上一步被平台中斷，記在 `interrupts`。回補的文章 `first_seen` 記文章日期，不進日報。三家都補完才把 `coverage:start` 往前移。D1 免費方案每日讀寫列數有上限（UTC 午夜重置，超過所有查詢都失敗）：回補每家每日有估算寫入上限 `writeBudget`，額度用完時同一則訊息延到重置後的時段再送、不推進；游標一律在待補資料寫完後才寫。已收錄比對用主鍵或索引，不要用前置萬用字元的 LIKE 掃整張表。2026-12-21 起帳號為 Workers Paid：D1 改為每月計量（無每日上限），Browser Run 每月含 10 小時、超過另計費；`browser.monthlySecondsBudget`（9 小時）到了就停用到下個月（UTC），天下回補另留 `monthReserveSeconds` 給每日掃描。放寬的只有我方額度，天下、商周的請求間隔、時段與被擋即停不變。
5. 改判定規則要同步加測試到 `test/classify.test.mjs`；改到「開頁才拿得到的欄位」時，既有資料需要重判（作者歸類 API 會自動重判該作者）。
5-1. 產業雷達只收官方或已確認可用的公開來源；新增來源要先看 robots.txt 與使用條款（中央社 RSS 限非商業使用，未授權前不啟用）。客戶由規則比對，不讓 AI 認客戶；AI 每日上限 `ai.dailyMax`，摘要完成即清掉內文節錄；原文在提示詞內標為資料、不當指示。模型會被 Cloudflare 停用，換模型前查 developers.cloudflare.com/workers-ai/models。文章頁只抓來源自己的網域（`articleHosts` 可補列）；暫時性錯誤 `fetch_status=retry` 最多 3 次。
5-2. `politeFetch` 不交給 fetch 自動轉址：每一跳都重新檢查 https、白名單與 robots.txt，最多 5 跳；要看 3xx 本身的呼叫端傳 `redirect: 'manual'`。
5-3. 上線防護：`scripts/deploy.mjs` 先跑 `scripts/predeploy.mjs`（lint＋單元測試），沒過不套遷移、不部署，不要加略過開關（`test/deploy-guard.test.mjs` 會擋）。main 有分支保護（`.github/branch-protection.json`）：只能透過 PR 合併，`check` 必須通過，不能直接推 main。
6. 不把 `config/clients.json`、D1 匯出檔或 `/api/data` 整包讀進 AI 對話。要了解現況，呼叫 `GET /api/summary`（50 行以內純文字）。

## 指令

```bash
npm ci
npm test          # 單元測試
npm run lint      # ESLint
npm run e2e       # 本機端到端：假網站＋本機 D1、佇列、cron
npm run check     # lint＋test＋打包檢查
npm run deploy    # 部署（Workers Builds 用這個；先跑 lint＋test，沒過就停）
```

## 尚未在正式網站驗證的假設

見 `docs/評估與待驗證.md` 第四節。改這些部分前先看正式環境的 `/api/runs` 紀錄。

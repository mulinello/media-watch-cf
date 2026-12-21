// Cloudflare Browser Run（免費方案每天 10 分鐘）。只用在必須執行 JavaScript 才看得到清單的頁面。
// Browser Run 的請求一律被標示為機器流量，對方網站可以辨識並拒絕；我們不做任何偽裝。
import puppeteer from '@cloudflare/puppeteer';

const dayKey = () => `browser:${new Date().toISOString().slice(0, 10)}`;
// Workers Paid 每月含 10 小時，超過另計費。月用量另記一筆，到 monthlySecondsBudget 就停用到下個月（UTC）
export const monthKey = () => `browser:month:${new Date().toISOString().slice(0, 7)}`;

export async function browserAvailable(rt) {
  if (!rt.env.BROWSER) return false;
  const used = (await rt.db.getState(dayKey()))?.seconds || 0;
  if (used >= (rt.settings.browser?.dailySecondsBudget ?? 480)) return false;
  const monthly = rt.settings.browser?.monthlySecondsBudget;
  if (!monthly) return true;
  return ((await rt.db.getState(monthKey()))?.seconds || 0) < monthly;
}

async function charge(rt, seconds) {
  for (const k of [dayKey(), monthKey()]) {
    const cur = (await rt.db.getState(k))?.seconds || 0;
    await rt.db.setState(k, { seconds: cur + seconds });
  }
}

// 免費方案每 20 秒只能開一個新瀏覽器。佇列延遲不保證錯開，所以開之前查上次開的時間，不到 21 秒就等。
// 等待是 I/O，不算 CPU 時間；最多等 25 秒，超過就照開並交給 429 重試處理。
const GAP_MS = 21000;
export async function launchGate(rt, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = () => Date.now()) {
  const last = (await rt.db.getState('browser:lastLaunch'))?.at || 0;
  const wait = Math.min(25000, last + GAP_MS - now());
  if (wait > 0) {
    rt.stats.launchWaitMs = (rt.stats.launchWaitMs || 0) + wait;
    await sleep(wait);
  }
  await rt.db.setState('browser:lastLaunch', { at: now() });
}

// 每頁逾時。整塊共用一個瀏覽器，一頁慢不該拖垮整塊，所以單頁上限比一般抓取短
const PAGE_TIMEOUT_MS = 20000;
// 瀏覽器本身壞掉（被平台關閉、連線中斷）時，後面的頁面也不用試了
const FATAL = /Target closed|Session closed|Protocol error|Connection closed|browser has disconnected|WebSocket/i;

/** 網址的站台根網域：www.cw.com.tw → cw.com.tw、events.storm.mg → storm.mg */
export const siteOf = (host) => host.replace(/^(www|events|m)\./, '');

// 媒體自家網域下的追蹤、廣告子網域（實測天下有 matomo、appier），一樣不載
const TRACKER_SUB = /^(matomo|appier|analytics|stats|track(ing)?|pixel|ads?|adserver|beacon|log)\./;

/**
 * 只放行白名單網站自己的資源（含其子網域與 browser.extraHosts 列的公開程式庫 CDN），其餘第三方一律中止；
 * 圖片、字型、影片也不載入。2026-12-21 實測天下首頁 276 個請求中 128 個是第三方（約 750 KB），
 * 財訊首頁的文章清單只靠自家 /graphql，廣告、追蹤、社群外掛擋掉不影響內容，可省 Browser Run 秒數。
 */
export function requestFilter(allowedHosts, extraHosts = []) {
  const sites = [...new Set(allowedHosts.map(siteOf))];
  const extra = new Set(extraHosts);
  return (url, type) => {
    if (['image', 'font', 'media'].includes(type)) return false;
    let host;
    try {
      const u = new URL(url);
      if (u.protocol === 'data:' || u.protocol === 'blob:') return true;
      host = u.hostname;
    } catch {
      return false;
    }
    if (extra.has(host)) return true;
    const site = sites.find((s) => host === s || host.endsWith(`.${s}`));
    return Boolean(site) && !(host !== site && TRACKER_SUB.test(host));
  };
}

/**
 * 開一個瀏覽器，依序處理多個網址，回傳每頁的 { url, status, html, links }。
 * 逐頁容錯：某一頁逾時或出錯，記成 { url, error } 後繼續下一頁，已讀到的頁面照常回傳。
 * 只有開不了瀏覽器（額度、限流）才整個丟例外。
 */
export async function renderPages(rt, urls, { linkPattern, waitMs = 1500, gapMs = 0 } = {}) {
  if (!(await browserAvailable(rt))) throw new Error('Browser Run 未設定或今日額度已用完');
  for (const u of urls) {
    if (!rt.settings.allowedHosts.includes(new URL(u).hostname)) throw new Error(`網域不在白名單：${u}`);
  }
  const t0 = Date.now();
  let browser;
  try {
    await launchGate(rt);
    // rt.launchBrowser 只給測試注入假瀏覽器用
    browser = await (rt.launchBrowser || ((b) => puppeteer.launch(b)))(rt.env.BROWSER);
  } catch (e) {
    // 免費方案每 20 秒只能開一個新瀏覽器、每天 10 分鐘。這是我們自己的額度，不是對方網站擋人。
    if (/time limit/i.test(e.message)) e.quota = true;
    else if (/429|rate limit/i.test(e.message)) e.rateLimited = true;
    throw e;
  }
  const out = [];
  const allow = requestFilter(rt.settings.allowedHosts, rt.settings.browser?.extraHosts);
  const pageTimeout = rt.settings.browser?.pageTimeoutMs ?? PAGE_TIMEOUT_MS;
  let blockedReq = 0;
  try {
    const page = await browser.newPage();
    await page.setUserAgent(rt.settings.userAgent);
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      if (req.isInterceptResolutionHandled?.()) return;
      if (allow(req.url(), req.resourceType())) return req.continue();
      blockedReq++;
      return req.abort();
    });
    for (let i = 0; i < urls.length; i++) {
      const url = urls[i];
      // 頁與頁之間放慢，加抖動，不以整齊節奏連續開頁
      if (i && gapMs) await new Promise((r) => setTimeout(r, gapMs + Math.floor(Math.random() * gapMs * 0.6)));
      try {
        const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: pageTimeout });
        const status = res?.status() || 0;
        if (status === 403 || status === 429) {
          out.push({ url, status, blocked: true });
          break;
        }
        // 轉址到白名單外的網站：不讀內容
        // 同站內轉址（例如 www 轉到根網域）照讀；轉到別的網站就不讀
        const finalHost = new URL(page.url()).hostname;
        if (!allow(page.url(), 'document')) {
          out.push({ url, status, error: `轉址到白名單外：${finalHost}` });
          continue;
        }
        await new Promise((r) => setTimeout(r, waitMs));
        const html = await page.content();
        let links = [];
        if (linkPattern) {
          links = await page.$$eval('a[href]', (as) => as.map((a) => ({ url: a.href, text: (a.textContent || '').trim() })));
          links = links.filter((l) => linkPattern.test(l.url));
        }
        out.push({ url, status, html, links });
      } catch (e) {
        const msg = /timeout/i.test(e.message) ? `逾時 ${Math.round(pageTimeout / 1000)} 秒` : e.message.slice(0, 120);
        out.push({ url, status: 0, error: msg });
        if (FATAL.test(e.message)) {
          for (const rest of urls.slice(i + 1)) out.push({ url: rest, status: 0, error: '瀏覽器中斷，未讀' });
          break;
        }
      }
    }
  } finally {
    await browser.close().catch(() => {});
    const sec = Math.ceil((Date.now() - t0) / 1000);
    await charge(rt, sec);
    rt.stats.browserSeconds = (rt.stats.browserSeconds || 0) + sec;
    rt.stats.browserPages = (rt.stats.browserPages || 0) + out.filter((p) => p.html).length;
    if (blockedReq) rt.stats.browserBlockedReq = (rt.stats.browserBlockedReq || 0) + blockedReq;
    const failed = out.filter((p) => p.error).length;
    if (failed) rt.stats.browserPageErrors = (rt.stats.browserPageErrors || 0) + failed;
  }
  return out;
}

// Cloudflare Browser Run（免費方案每天 10 分鐘）。只用在必須執行 JavaScript 才看得到清單的頁面。
// Browser Run 的請求一律被標示為機器流量，對方網站可以辨識並拒絕；我們不做任何偽裝。
import puppeteer from '@cloudflare/puppeteer';

const dayKey = () => `browser:${new Date().toISOString().slice(0, 10)}`;

export async function browserAvailable(rt) {
  if (!rt.env.BROWSER) return false;
  const used = (await rt.db.getState(dayKey()))?.seconds || 0;
  return used < (rt.settings.browser?.dailySecondsBudget ?? 480);
}

async function charge(rt, seconds) {
  const k = dayKey();
  const cur = (await rt.db.getState(k))?.seconds || 0;
  await rt.db.setState(k, { seconds: cur + seconds });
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

/** 開一個瀏覽器，依序處理多個網址，回傳每頁的 { url, html, links } */
export async function renderPages(rt, urls, { linkPattern, waitMs = 1500 } = {}) {
  if (!(await browserAvailable(rt))) throw new Error('Browser Run 未設定或今日額度已用完');
  for (const u of urls) {
    if (!rt.settings.allowedHosts.includes(new URL(u).hostname)) throw new Error(`網域不在白名單：${u}`);
  }
  const t0 = Date.now();
  let browser;
  try {
    await launchGate(rt);
    browser = await puppeteer.launch(rt.env.BROWSER);
  } catch (e) {
    // 免費方案每 20 秒只能開一個新瀏覽器、每天 10 分鐘。這是我們自己的額度，不是對方網站擋人。
    if (/time limit/i.test(e.message)) e.quota = true;
    else if (/429|rate limit/i.test(e.message)) e.rateLimited = true;
    throw e;
  }
  const out = [];
  try {
    const page = await browser.newPage();
    await page.setUserAgent(rt.settings.userAgent);
    // 不載入圖片、字型、影片：省時間也減輕對方負擔
    await page.setRequestInterception(true);
    page.on('request', (req) => (['image', 'font', 'media'].includes(req.resourceType()) ? req.abort() : req.continue()));
    for (const url of urls) {
      const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      const status = res?.status() || 0;
      if (status === 403 || status === 429) {
        out.push({ url, status, blocked: true });
        break;
      }
      await new Promise((r) => setTimeout(r, waitMs));
      const html = await page.content();
      let links = [];
      if (linkPattern) {
        links = await page.$$eval('a[href]', (as) => as.map((a) => ({ url: a.href, text: (a.textContent || '').trim() })));
        links = links.filter((l) => linkPattern.test(l.url));
      }
      out.push({ url, status, html, links });
    }
  } finally {
    await browser.close();
    await charge(rt, Math.ceil((Date.now() - t0) / 1000));
    rt.stats.browserSeconds = (rt.stats.browserSeconds || 0) + Math.ceil((Date.now() - t0) / 1000);
  }
  return out;
}

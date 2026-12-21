// 五家競媒的抓取策略。每家兩個動作：
//   discover(rt)      找出今天的新網址（免費來源：sitemap、首頁、編號探測），回傳 items
//   fetch(rt, item)   取回判定需要的欄位；回傳 null 代表這個編號不存在（探測落空）
// 新增一家媒體：在這裡加一個物件，並把網域加進 config/settings.json 的 allowedHosts。
import { politeFetch } from '../net/http.js';
import { renderPages, browserAvailable } from '../net/browser.js';
import { parseArticle, parseSitemap, absLinks, decode, headAuthor, BT_SOURCE_DONE } from '../core/parse.js';
import { norm, authorKind } from '../core/classify.js';
import { frontierIds } from '../core/probes.js';
import { dueRetries } from '../probes.js';

// 作者是這幾種時，光看 head 判斷不了，才續讀內文找「本文為廣編」「委刊」等字樣
const NEEDS_BODY = new Set(['unknown', 'none', 'org-weak', 'team']);
/** 先讀到 </head>；作者不是已知記者（或媒體自家記者頁）時，續讀到 </article> 或上限為止 */
// 今周刊廣編：作者欄是廣編名冊，出資者在標題下方「XX 提供」，多讀約 15 KB 到那一欄為止（不占續讀配額）
const SPONSOR_KINDS = new Set(['sponsored-roster', 'sponsored-phrase']);
export const headThenBody = (rt, source) => () => {
  let headLen = 0;
  let sponsorOnly = false;
  return {
    test(win, full) {
      if (sponsorOnly) return BT_SOURCE_DONE.test(full.slice(headLen)) || full.length - headLen > 40000;
      if (!headLen) {
        if (!/<\/head>/i.test(win)) return false;
        const { author, authorUrl } = headAuthor(full);
        const staff = source === 'storm' && /storm\.mg\/(author|authors|writer)\//i.test(authorUrl);
        const kind = authorKind(author, rt.ctx).kind;
        if (source === 'bt' && SPONSOR_KINDS.has(kind)) {
          headLen = full.length;
          sponsorOnly = true;
          return BT_SOURCE_DONE.test(full);
        }
        if (staff || !NEEDS_BODY.has(kind)) return true;
        // 每批最多續讀幾篇：記者名冊還沒收斂時（上線初期）避免整批都下載內文
        if ((rt.stats.bodyReads || 0) >= (rt.settings.bodyReadPerChunk ?? 4)) return true;
        headLen = full.length;
        rt.stats.bodyReads = (rt.stats.bodyReads || 0) + 1;
        return false;
      }
      return /<\/article>/i.test(win) || full.length - headLen > (rt.settings.bodyReadMaxBytes || 250000);
    },
  };
};

const idNum = (u, re) => Number(u.match(re)?.[1] || 0);

async function fetchArticle(rt, item, stopAt, extra = {}) {
  const r = await politeFetch(rt, item.url, { stopAt, ...extra });
  if (r.robots) return { robots: true };
  if (r.status !== 200) return null;
  return parseArticle(r.text, item.source, rt.ctx.signals);
}

// ---------- 風傳媒：news sitemap（約 2 天量）每天抓一次就不會漏 ----------
const storm = {
  id: 'storm',
  async discover(rt) {
    const s = rt.settings.sources.storm;
    const items = [];
    const r = await politeFetch(rt, s.newsSitemap, { conditional: 'etag:storm-sitemap', accept: 'application/xml,text/xml' });
    if (r.status === 200) {
      for (const x of parseSitemap(r.text)) if (/\/article\/\d+/.test(x.url)) items.push({ ...x, source: 'storm' });
    } else if (!r.notModified) rt.warn(`sitemap HTTP ${r.status}`);
    // 品牌專輯是 SPA，每週一次用 Browser Run 看一眼
    const weekday = new Date(Date.now() + 8 * 3600e3).getUTCDay();
    if (s.campaignPage && weekday === s.campaignWeekday && (await browserAvailable(rt))) {
      try {
        const [p] = await renderPages(rt, [s.campaignPage], { linkPattern: /events\.storm\.mg|storm\.mg\/special/ });
        if (p.error) rt.warn(`品牌專輯讀取失敗：${p.error}`);
        for (const l of p.links || []) {
          if (/\.(jpe?g|png|gif|webp|svg)(\?|$)/i.test(l.url)) continue;
          items.push({ url: l.url.split('#')[0], title: norm(l.text), date: null, source: 'storm', zone: true, prefetched: true, authorProvided: false });
        }
      } catch (e) {
        rt.warn(`品牌專輯：${e.message}`);
      }
    }
    return items;
  },
  // 作者在 <head> 的 JSON-LD；已知記者讀到 </head> 就斷線（實測整頁 780 KB，head 約 60 KB），其餘續讀內文
  fetch: (rt, item) => fetchArticle(rt, item, headThenBody(rt, 'storm')),
};

// ---------- 今周刊：news-sitemap.xml 給最新 200 篇 ----------
const BT_POST = /businesstoday\.com\.tw\/article\/category\/(\d+)\/post\/(\d{12})/;
const bt = {
  id: 'bt',
  async discover(rt) {
    const r = await politeFetch(rt, rt.settings.sources.bt.newsSitemap, { conditional: 'etag:bt-sitemap', accept: 'application/xml,text/xml' });
    if (r.status !== 200) {
      if (!r.notModified) rt.warn(`news-sitemap HTTP ${r.status}`);
      return [];
    }
    return parseSitemap(r.text)
      .filter((x) => BT_POST.test(x.url))
      .map((x) => ({ ...x, source: 'bt' }));
  },
  fetch: (rt, item) => fetchArticle(rt, item, headThenBody(rt, 'bt')),
  /**
   * 回補：依編號（YYYYMMDD＋四位流水號）讀一篇。網址的分類代碼錯了網站會轉到正確分類，
   * 編號不存在會轉回首頁；先只看轉址標頭，不存在就不下載首頁。
   */
  async byId(rt, pid) {
    const url = `https://www.businesstoday.com.tw/article/category/${rt.settings.sources.bt.anyCategory || 80392}/post/${pid}`;
    const first = await politeFetch(rt, url, { redirect: 'manual', stopAt: headThenBody(rt, 'bt') });
    if (first.robots) return null;
    let r = first;
    let target = url;
    if (first.redirected !== undefined) {
      const next = first.redirected ? new URL(first.redirected, url).toString() : '';
      if (!BT_POST.test(next)) return null;
      target = next;
      r = await politeFetch(rt, target, { stopAt: headThenBody(rt, 'bt') });
    }
    if (r.robots || r.status !== 200) return null;
    const art = parseArticle(r.text, 'bt', rt.ctx.signals);
    return art?.title ? { art, url: r.finalUrl || target } : null;
  },
};

// ---------- 商業周刊：首頁 ＋ 廣編（/indep/）編號探測 ----------
const BW_ART = /businessweekly\.com\.tw\/[a-z]+\/(?:blog|indep)\/(\d+)/;
const bw = {
  id: 'bw',
  async discover(rt) {
    const s = rt.settings.sources.bw;
    const items = new Map();
    let maxIndep = 0;
    for (const p of s.listPages) {
      const r = await politeFetch(rt, p);
      if (r.status !== 200) {
        rt.warn(`${p} HTTP ${r.status}`);
        continue;
      }
      for (const u of absLinks(r.text, p, BW_ART)) {
        const indep = /\/indep\//.test(u);
        items.set(u, { url: u, source: 'bw', ...(indep ? { pid: idNum(u, BW_ART) } : {}) });
        if (indep) maxIndep = Math.max(maxIndep, idNum(u, BW_ART));
      }
    }
    // 廣編編號連續：從游標（確認存在的最大編號）往後逐號探測，不跳號；首頁上更大的編號只用來決定要探多遠。
    // 游標只在抓到文章後前進（見 probes.js recordProbes），中間沒抓到的編號進待補清單回頭重探。
    const cur = (await rt.db.getState('cursor:bw-indep'))?.id || s.indepSeedId;
    const homeIds = new Set([...items.values()].map((i) => i.pid).filter(Boolean));
    // 首頁上離游標太遠的編號（另一個系列）不拿來決定探測範圍
    const jump = rt.settings.probe?.maxJump || 500;
    const top = Math.max(cur, maxIndep <= cur + jump ? maxIndep : 0) + s.indepProbeMax;
    for (const id of frontierIds({ cursor: cur, top, cap: s.indepFrontierMax || 40 })) {
      if (homeIds.has(id)) continue;
      items.set(`probe:${id}`, { url: `https://www.businessweekly.com.tw/${s.indepChannels[0]}/indep/${id}`, source: 'bw', probe: 'bw-indep', pid: id });
    }
    for (const id of await dueRetries(rt, 'bw', s.retryMax ?? 20)) {
      items.set(`probe:${id}`, { url: `https://www.businessweekly.com.tw/${s.indepChannels[0]}/indep/${id}`, source: 'bw', probe: 'bw-indep', pid: id, retry: true });
    }
    return [...items.values()];
  },
  async fetch(rt, item) {
    const stopAt = /id=["']gtm_isAD["'][^>]*>/i;
    if (item.probe !== 'bw-indep') return fetchArticle(rt, item, stopAt);
    // 不知道頻道：依序試，頻道錯會轉址到 /WebSite/Error404，用 manual 轉址只看標頭不下載內容。
    // 游標不在這裡推進：由 pipeline 收齊這塊的結果後交給 recordProbes。
    for (const ch of rt.settings.sources.bw.indepChannels) {
      const url = `https://www.businessweekly.com.tw/${ch}/indep/${item.pid}`;
      const r = await politeFetch(rt, url, { redirect: 'manual', stopAt });
      if (r.robots) return { robots: true };
      if (r.status === 200 && !/Error404/i.test(r.text.slice(0, 2000))) return { ...parseArticle(r.text, 'bw', rt.ctx.signals), url };
      if (r.status === 404) return null;
    }
    return null;
  },
  /** 回補：依編號讀一篇（同探測），回傳 { art, url } 或 null */
  async byId(rt, pid) {
    const art = await bw.fetch(rt, { source: 'bw', probe: 'bw-indep', pid, url: '' });
    return art && !art.robots ? { art, url: art.url } : null;
  },
  chunkSize: 4, // 探測一個編號最多試 6 個頻道，壓在每次 50 個外部請求以內
};

// ---------- 天下雜誌：文章編號連續，從首頁最大編號往回補到上次進度 ----------
const CW_ART = /cw\.com\.tw\/article\/(\d+)/;
const cwStop = () => {
  let afterH1 = false;
  return {
    test(win) {
      if (!afterH1 && /<\/h1>/i.test(win)) afterH1 = true;
      return afterH1 && /\/author\/\d+["'][^>]*>[^<]{1,60}<\/a>/i.test(win);
    },
  };
};
const cw = {
  id: 'cw',
  async discover(rt) {
    const s = rt.settings.sources.cw;
    let homeMax = 0;
    const direct = s.browserDirect && (await browserAvailable(rt));
    try {
      if (direct) {
        // 天下對 Workers 直接連線回 403，但放行有標示身分的 Browser Run，就只走這條，不浪費會被拒的請求
        const [p] = await renderPages(rt, [s.homePage], { linkPattern: CW_ART, waitMs: 500 });
        if (p.blocked) rt.warn(`首頁被擋（${p.status}），改用上次進度盲探`);
        else if (p.error) rt.warn(`首頁讀取失敗（${p.error}），改用上次進度盲探`);
        else for (const l of p.links || []) homeMax = Math.max(homeMax, idNum(l.url, CW_ART));
      } else {
        const r = await politeFetch(rt, s.homePage);
        if (r.status === 200) for (const u of absLinks(r.text, s.homePage, CW_ART)) homeMax = Math.max(homeMax, idNum(u, CW_ART));
        else rt.warn(`首頁 HTTP ${r.status}`);
      }
    } catch (e) {
      if (!e.blocked && !e.rateLimited && !e.quota) throw e;
      rt.warn(`首頁讀不到（${e.status || e.message}），改用上次進度盲探`);
    }
    // 游標＝確認存在的最大編號，只在抓到文章後前進（probes.js recordProbes）。
    // 從首頁最大編號往回探到游標；落後太多時先探最新 probeMax 篇，其餘在游標前進時登記為待補，不再默默略過。
    const saved = (await rt.db.getState('cursor:cw'))?.id;
    const cur = saved || Math.max(s.seedId, homeMax) - s.firstRunBack;
    if (!saved) await rt.db.setState('cursor:cw', { id: cur });
    const top = homeMax || cur + (s.blindAhead || 30); // 首頁讀不到時只能從游標往後盲探
    if (top - cur > s.probeMax) rt.warn(`落後 ${top - cur} 篇，先探最新 ${s.probeMax} 篇，其餘排入待補清單`);
    const items = frontierIds({ cursor: cur, top, cap: s.probeMax, order: 'desc' }).map((id) => ({ url: `https://www.cw.com.tw/article/${id}`, source: 'cw', probe: 'cw-id', pid: id }));
    for (const id of await dueRetries(rt, 'cw', s.retryMax ?? 40)) items.push({ url: `https://www.cw.com.tw/article/${id}`, source: 'cw', probe: 'cw-id', pid: id, retry: true });
    return items; // 新到舊，額度不夠時先處理最新的
  },
  fetch: (rt, item) => fetchArticle(rt, item, cwStop),
  /** 回補：一個 Browser Run 工作階段讀一組編號 */
  byIds: (rt, pids) => cwFetchAll(rt, pids.map((pid) => ({ url: `https://www.cw.com.tw/article/${pid}`, source: 'cw', pid }))),
  // browserDirect 時整塊用一個 Browser Run 工作階段讀完（見 pipeline fetchAllChunk）
  useFetchAll: (rt) => Boolean(rt.settings.sources.cw.browserDirect && rt.env.BROWSER),
  fetchAll: (rt, items) => cwFetchAll(rt, items),
  // 一般抓取被擋時，用 Browser Run 補
  async fetchBlocked(rt, items) {
    if (!rt.settings.sources.cw.browserFallback || !(await browserAvailable(rt))) return [];
    const pages = await renderPages(rt, items.slice(0, 15).map((i) => i.url), { waitMs: 500, gapMs: rt.settings.sources.cw.browserPageGapMs || 0 });
    return pages
      .filter((p) => p.html)
      .map((p) => ({ item: items.find((i) => i.url === p.url), art: parseArticle(p.html, 'cw', rt.ctx.signals) }));
  },
  chunkSize: 15, // 一塊開一次瀏覽器
  chunkDelaySeconds: 25, // 免費方案每 20 秒才能開一個新瀏覽器
};

async function cwFetchAll(rt, items) {
  if (!(await browserAvailable(rt))) {
    const e = new Error('Browser Run 今日額度已用完');
    e.quota = true;
    throw e;
  }
  const pages = await renderPages(rt, items.map((i) => i.url), { waitMs: 300, gapMs: rt.settings.sources.cw.browserPageGapMs || 0 });
  return pages.map((p) => {
    const item = items.find((i) => i.url === p.url);
    if (p.blocked) return { item, blocked: true, status: p.status };
    // 這一頁逾時或出錯：不是編號不存在，交給上層重試
    if (p.error) return { item, error: p.error };
    // 編號不存在（404）或不是文章頁：當作探測落空
    if (p.status !== 200 || !p.html) return { item, art: null };
    const art = parseArticle(p.html, 'cw', rt.ctx.signals);
    return { item, art: art?.title ? art : null };
  });
}

// ---------- 財訊：前台是 SPA，用 Browser Run 看首頁清單 ----------
const WEALTH_ART = /wealth\.com\.tw\/articles\/[0-9a-f-]{36}/;
const wealth = {
  id: 'wealth',
  async discover(rt) {
    const s = rt.settings.sources.wealth;
    let links = [];
    if (s.useBrowser && (await browserAvailable(rt))) {
      const [p] = await renderPages(rt, [s.homePage], { linkPattern: WEALTH_ART });
      if (p.blocked) rt.warn(`首頁被擋 ${p.status}`);
      else if (p.error) rt.warn(`首頁讀取失敗：${p.error}`);
      links = p.links || [];
    } else {
      const r = await politeFetch(rt, s.homePage);
      if (r.status === 200) links = absLinks(r.text, s.homePage, WEALTH_ART).map((url) => ({ url, text: '' }));
      if (!links.length) rt.warn('首頁沒有文章連結（SPA 需 Browser Run）');
    }
    const seen = new Map();
    for (const l of links) {
      const url = l.url.split(/[?#]/)[0];
      if (!seen.has(url) || (!seen.get(url).title && l.text)) seen.set(url, { url, title: norm(decode(l.text)), source: 'wealth', authorProvided: false });
    }
    return [...seen.values()];
  },
  // 財訊前台不提供作者，只拿 og 標題與摘要，靠客戶名與弱訊號判定
  fetch: (rt, item) => fetchArticle(rt, item, /<\/head>/i).then((a) => a && { ...a, author: '', title: a.title || item.title }),
};

export const SOURCES = { storm, bt, bw, cw, wealth };

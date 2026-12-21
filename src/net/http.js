// 對外抓取：只連白名單網域、遵守 robots.txt、同站間隔、讀到需要的欄位就斷線。
// 被擋（403／429／挑戰頁）一律停手，不重試、不偽裝。
import { isChallenge } from '../core/parse.js';
import { robotsAllows, robotsState } from './robots.js';

const lastHit = new Map(); // host -> 上次請求時間（同一個 isolate 內有效）
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Blocked extends Error {
  constructor(url, status, why) {
    super(`被擋 ${status} ${why} ${url}`);
    this.status = status;
    this.blocked = true;
  }
}

/**
 * @param {object} rt  執行環境：{ env, settings, stats, db }
 * @param {string} url
 * @param {object} o   { stopAt: RegExp, maxBytes, redirect: 'manual' 時不跟轉址, conditional: stateKey, ua, accept }
 * @returns {Promise<{status:number, text:string, url:string, notModified?:boolean, redirected?:string}>}
 */
const MAX_HOPS = 5;

/**
 * 協定與網域檢查；轉址的每一跳都要過。
 * hosts：這次請求限定的網域（例如產業雷達某來源的文章網域），不給就用全域白名單。
 * 只接受 https、預設 443、不帶帳密。
 */
export function assertAllowed(settings, url, hosts) {
  const u = new URL(url);
  if (u.protocol !== 'https:') throw new Error(`只允許 https：${url}`);
  if (u.port && u.port !== '443') throw new Error(`只允許 443 埠：${url}`);
  if (u.username || u.password) throw new Error(`網址不可帶帳密：${u.hostname}`);
  const host = u.hostname.toLowerCase();
  const allow = (hosts || settings.allowedHosts).map((h) => h.toLowerCase());
  if (!allow.includes(host) || !settings.allowedHosts.some((h) => h.toLowerCase() === host)) throw new Error(`網域不在白名單：${host}`);
  return u;
}

/**
 * 轉址不交給 fetch 自動跟：每一跳都重新檢查 https、白名單（含 o.hosts 限定）與 robots.txt，最多 5 跳。
 * o.redirect：'manual' 直接把 3xx 交回呼叫端（與 fetch 相同）；'error' 遇到 3xx 丟錯；其他（預設）逐跳跟。
 * 回傳的 url 一律是呼叫端給的原網址；有轉址時另附 finalUrl。
 */
export async function politeFetch(rt, url, o = {}) {
  if (o.redirect === 'manual') return fetchOnce(rt, url, o);
  let cur = url;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    const r = await fetchOnce(rt, cur, o);
    if (r.redirected === undefined) return hop ? { ...r, url, finalUrl: cur } : r;
    if (o.redirect === 'error') throw new Error(`不接受轉址：${url}`);
    if (!r.redirected) return { status: r.status, text: '', url };
    const next = new URL(r.redirected, cur).toString();
    try {
      assertAllowed(rt.settings, next, o.hosts);
    } catch (e) {
      // 記進執行紀錄，健康檢查會列出原網址與轉址目標，合法的跨站轉址可據此補白名單
      const list = (rt.stats.redirectBlocked ||= []);
      if (list.length < 5) list.push(`${url} → ${next}`);
      throw e;
    }
    cur = next;
  }
  throw new Error(`轉址超過 ${MAX_HOPS} 次：${url}`);
}

export function hostGap(settings, host, rnd = Math.random) {
  const per = settings.hostIntervalMs?.[host];
  if (per) return per + Math.floor(rnd() * per * 0.5);
  return (settings.minIntervalMs ?? 1000) + Math.floor(rnd() * 300);
}

async function fetchOnce(rt, url, o) {
  const { settings } = rt;
  const u = assertAllowed(settings, url, o.hosts);
  if (!o.skipRobots && !(await robotsAllows(rt, u))) {
    rt.stats.robotsSkipped = (rt.stats.robotsSkipped || 0) + 1;
    // robotsUnknown：暫時取不到 robots.txt（網路錯誤、5xx），不是網站明確禁止
    return { status: 0, text: '', url, robots: true, robotsUnknown: robotsState(u) === 'unknown' };
  }
  // 同站間隔：預設 1 秒，加 0～300 ms 抖動，避免整齊的機器節奏；
  // 對自動化程式較敏感的網站可在 hostIntervalMs 拉長，抖動放大到間隔的一半
  const gap = hostGap(settings, u.hostname);
  const wait = (lastHit.get(u.hostname) || 0) + gap - Date.now();
  if (wait > 0) await sleep(wait);
  lastHit.set(u.hostname, Date.now());

  const headers = {
    'user-agent': o.ua || settings.userAgent,
    'accept-language': 'zh-TW,zh;q=0.9,en;q=0.5',
    accept: o.accept || 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  };
  let cond = null;
  if (o.conditional && rt.db) {
    cond = await rt.db.getState(o.conditional);
    if (cond?.etag) headers['if-none-match'] = cond.etag;
    if (cond?.lastModified) headers['if-modified-since'] = cond.lastModified;
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), settings.timeoutMs || 20000);
  const target = rt.rewrite ? rt.rewrite(url) : url;
  try {
    const res = await fetch(target, { headers, redirect: 'manual', signal: ac.signal });
    rt.stats.requests = (rt.stats.requests || 0) + 1;
    if (res.status === 304) return { status: 304, text: '', url, notModified: true };
    if (res.status >= 300 && res.status < 400) {
      res.body?.cancel();
      return { status: res.status, text: '', url, redirected: res.headers.get('location') || '' };
    }
    if (res.status === 429) {
      res.body?.cancel();
      throw new Blocked(url, 429, '限流');
    }
    if (res.status === 403 || res.headers.get('cf-mitigated') === 'challenge') {
      const peek = await res.text().catch(() => '');
      throw new Blocked(url, res.status, isChallenge(res.status, res.headers, peek) ? '挑戰頁' : '拒絕');
    }
    if (!res.ok) {
      res.body?.cancel();
      return { status: res.status, text: '', url };
    }
    const text = await readUntil(res, o.stopAt, o.maxBytes || settings.maxBytes || 600000, ac);
    rt.stats.bytes = (rt.stats.bytes || 0) + text.length;
    if (res.status === 503 && isChallenge(503, res.headers, text)) throw new Blocked(url, 503, '挑戰頁');
    if (o.conditional && rt.db) {
      const etag = res.headers.get('etag');
      const lastModified = res.headers.get('last-modified');
      if (etag || lastModified) await rt.db.setState(o.conditional, { etag, lastModified });
    }
    return { status: res.status, text, url };
  } finally {
    clearTimeout(timer);
  }
}

/** 串流讀取；只拿最新一塊加 256 字重疊去比對，避免整段字串反覆掃描吃 CPU */
export async function readUntil(res, stopAt, maxBytes, ac) {
  if (!res.body) return '';
  if (typeof stopAt === 'function') stopAt = stopAt(); // 有狀態的比對器（例如天下要先過 </h1>）
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let text = '';
  let read = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    read += value.byteLength;
    const chunk = dec.decode(value, { stream: true });
    const from = Math.max(0, text.length - 256);
    text += chunk;
    // 第二個參數給有狀態比對器用（例如讀完 head 後要看作者決定是否續讀內文）；RegExp.test 會忽略它
    if ((stopAt && stopAt.test(text.slice(from), text)) || read >= maxBytes) {
      try {
        await reader.cancel();
      } catch {
        /* 已關閉 */
      }
      ac?.abort();
      break;
    }
  }
  return text;
}

// 判定核心：純函式，不碰網路與儲存，Workers 與 Node 測試共用。
// 來源：前一版 lib/core.mjs；2026-12-11 依還原測試報告第六節修正（自家單位、記者頁、轉載清單）。
// ---------- 文字工具 ----------
export const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
const lc = (s) => (s || '').toLowerCase();
const isAsciiWord = (s) => /^[\x20-\x7e]+$/.test(s);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 中文用包含比對；英文要整個詞相符（LV 不中別的單字，Omega 不中 Omega-3） */
// 英文詞的 RegExp 預先編譯並快取：Workers 免費方案每次執行只有 10 ms CPU
const RE_CACHE = new Map();
const wordRe = (term, flags) => {
  const k = flags + term;
  let re = RE_CACHE.get(k);
  if (!re) {
    re = new RegExp(`(?<![A-Za-z0-9\\-])${escapeRe(term)}(?![A-Za-z0-9\\-])`, flags);
    RE_CACHE.set(k, re);
  }
  re.lastIndex = 0;
  return re;
};
export function termIn(text, term) {
  if (!text || !term) return false;
  if (isAsciiWord(term)) return wordRe(term, 'i').test(text);
  return text.includes(term);
}
const countIn = (text, term) => {
  if (!text) return 0;
  if (isAsciiWord(term)) return (text.match(wordRe(term, 'gi')) || []).length;
  return text.split(term).length - 1;
};

// 「工商服務」「工商時間」會出現在校名（中山工商服務隊）等一般文字裡，要在開頭、標點括號或「為／屬」之後才算標示
const CONTEXT_MARKS = new Set(['工商服務', '工商時間']);
export function markIn(text, m) {
  if (!CONTEXT_MARKS.has(m)) return termIn(text, m);
  return new RegExp(`(?:^|[\\s【\\[（(「『｜|:：、，,。；;]|為|屬|係)${m}`).test(text || '');
}

// ---------- 客戶與產業 ----------
export function matchClients(item, clients, { sponsored = false } = {}) {
  const hits = [];
  const title = item.title || '';
  const summary = item.summary || '';
  const author = item.author || '';
  const all = [title, summary, author].join('\n');
  for (const ind of clients?.industries || []) {
    for (const c of ind.clients) {
      const names = [c.name, ...(c.aliases || [])];
      let ok = false;
      if (ind.strict && !sponsored) {
        ok = names.some((n) => termIn(title, n) || termIn(author, n) || countIn(summary, n) >= 2);
      } else {
        ok = names.some((n) => termIn(all, n));
      }
      if (ok) hits.push({ industry: ind.name, client: c.name });
    }
  }
  const industries = new Set(hits.map((h) => h.industry));
  for (const ind of clients?.industries || []) {
    if ((ind.topics || []).some((t) => termIn(title, t) || termIn(summary, t))) industries.add(ind.name);
  }
  return { clients: hits, industries: [...industries] };
}

// ---------- 作者判斷 ----------
export function authorKind(author, ctx) {
  const a = norm(author);
  const { signals, authors, clients } = ctx;
  if (!a) return { kind: 'none' };
  const la = lc(a);
  if (authors.sponsored.some((s) => a.includes(s))) return { kind: 'sponsored-roster' };
  if (authors.journalist.includes(a)) return { kind: 'journalist' };
  if (authors.auto?.includes(a)) return { kind: 'journalist', auto: true };
  if (signals.reprintSources.some((s) => termIn(a, s))) return { kind: 'reprint' };
  if ((signals.ownUnits || []).some((u) => a.includes(u)) || (signals.ownUnitSuffix || []).some((s) => a.endsWith(s))) return { kind: 'own-unit' };
  if (signals.authorPhrases.some((p) => la.includes(lc(p)))) return { kind: 'sponsored-phrase' };
  // 多人頓號共同署名：視為編輯部採訪團隊
  if (/[、]/.test(a) && a.split(/[、]/).length >= 2 && !/[,，]/.test(a)) return { kind: 'team' };
  const parts = a.split(/[,，／/]/).map((x) => x.trim()).filter(Boolean);
  for (const p of parts) {
    if (signals.orgStrongSuffix.some((s) => p.endsWith(s) && p.length > s.length)) return { kind: 'org-strong', part: p };
  }
  for (const ind of clients?.industries || []) {
    for (const c of ind.clients) if ([c.name, ...(c.aliases || [])].some((n) => parts.includes(n))) return { kind: 'org-client' };
  }
  for (const p of parts) {
    if (signals.orgWeakSuffix.some((s) => p.endsWith(s))) return { kind: 'org-weak', part: p };
  }
  const pureCn = a.replace(/\s/g, '');
  if (/^[一-鿿]+$/.test(pureCn) && pureCn.length >= (signals.orgMinChineseLen || 5)) return { kind: 'org-weak', part: a };
  return { kind: 'unknown' };
}

// 風傳媒 JSON-LD 的作者若連到站內作者頁，視為自家寫手（還原測試報告第七節第 6 點）
const hasStaffProfile = (item) => item.staffProfile || (item.source === 'storm' && /storm\.mg\/(author|authors|writer)\//i.test(item.authorUrl || ''));

// 風傳媒品牌專輯頁上的導覽列、熱門新聞也是 storm.mg/article 連結，只有活動微網站與 /special 才算專區
// （2026-12-21 復核：15 篇一般新聞因此被判廣編）
const STORM_ZONE = /^https?:\/\/(events\.storm\.mg\/|www\.storm\.mg\/special)/i;
export const zoneTrusted = (item) => !!item.zone && (item.source !== 'storm' || STORM_ZONE.test(item.url || ''));

/**
 * 品牌專輯的存檔：沒有發布日期、而且在 baseline 那天（第一次掃專區）以前就看到的活動微網站，
 * 是專區歷年累積的舊活動，不是統計期間的新廣編。仍判廣編、可搜尋，但不進帳本。
 */
export function isZoneArchive(item, baseline) {
  if (!baseline || !zoneTrusted(item) || item.date) return false;
  const seen = String(item.firstSeen || '').slice(0, 10);
  return !!seen && seen <= baseline;
}

// ---------- 判定 ----------
/**
 * item: { source, url, title, summary, author, authorProvided, badge, zone, body, date }
 * 回傳 { verdict: 'sponsored'|'exec'|'suspect'|'editorial', score, reasons[], industries, clients }
 */
export function classify(item, ctx) {
  const { signals } = ctx;
  const reasons = [];
  const strong = [];
  const title = item.title || '';
  const summary = item.summary || '';
  const author = norm(item.author);
  const ak = authorKind(author, ctx);
  const markText = [title, summary].join('\n');

  if (item.badge) {
    reasons.push(`官方徽章：${item.badge === true ? '是' : item.badge}`);
    return finish('sponsored', 100);
  }
  if (zoneTrusted(item)) strong.push('來自廣編專區');
  if (ak.kind === 'sponsored-roster') strong.push('作者在廣編名冊');
  if (ak.kind === 'sponsored-phrase') strong.push('作者欄含廣編詞組');
  if (ak.kind === 'org-strong') strong.push(`作者是機構名（${ak.part}）`);
  if (ak.kind === 'org-client') strong.push('作者是客戶名單上的公司');
  const strongHit = signals.strongMarks.filter((m) => markIn(markText, m) || (ak.kind !== 'reprint' && markIn(author, m)));
  if (strongHit.length) strong.push(`標題摘要有廣編字樣：${strongHit.slice(0, 3).join('、')}`);
  // 抓取時已在內文比對過的字樣（bodyMarks），或測試直接給的內文（body）
  // 舊資料存的字樣要再對一次現行清單（移出清單的短詞不再算）
  const bodyHit = item.bodyMarks?.length ? item.bodyMarks.filter((m) => signals.bodyMarks.includes(m)) : item.body ? signals.bodyMarks.filter((m) => termIn(item.body, m)) : [];
  if (bodyHit.length) strong.push(`內文有廣編字樣：${bodyHit.slice(0, 3).join('、')}`);

  // 今周刊整傳署名的稿件：標了「XX 提供」的可能只是新聞稿轉發，出資者欄還沒讀過的也不確定，
  // 都列疑似；只有整傳自己寫（讀過、沒有提供者）或標題摘要內文另有廣編字樣的才算確定廣編
  // 內文裡的整傳署名行本身（例：「文／整合傳播企劃製作」）不算另有廣編字樣
  const bodyOther = bodyHit.filter((m) => !author.includes(m));
  if (item.source === 'bt' && /整合傳播/.test(author) && !item.badge && !zoneTrusted(item) && !bodyOther.length && !signals.strongMarks.some((m) => markIn(markText, m)) && item.sponsor !== '-') {
    reasons.push(item.sponsor ? `整傳署名但標「${item.sponsor} 提供」，可能是新聞稿轉發` : '整傳署名，提供者欄尚未讀取');
    return finish('suspect', 50);
  }

  // 只靠作者是機構名（沒有官方標示、廣編專區、名冊或廣編字樣）不夠明確，列疑似：可能是專欄、投稿或轉載
  const orgOnly = (ak.kind === 'org-strong' || ak.kind === 'org-client') && strong.length === 1;
  if (orgOnly) {
    reasons.push(`作者是機構名（${ak.part || author}），無官方廣編標示`);
    return finish('suspect', 50);
  }

  if (strong.length) {
    reasons.push(...strong);
    return finish('sponsored', Math.min(95, 70 + (strong.length - 1) * 10));
  }

  const ci = matchClients(item, ctx.clients);
  const weakHit = signals.weakMarks.filter((m) => termIn(markText, m));

  // 高層專訪
  const execTitle = signals.execTitles.find((t) => termIn(title, t));
  const execCue = signals.execCues.filter((t) => termIn(title, t));
  if (execTitle && (execCue.length || ci.clients.length)) {
    reasons.push(`高層專訪：${execTitle}${execCue.length ? '＋' + execCue.join('、') : ''}${ci.clients.length ? '＋客戶 ' + ci.clients[0].client : ''}`);
    return finish('exec', Math.min(65, 50 + 5 * (execCue.length + (ci.clients.length ? 1 : 0))), ci);
  }

  // 疑似
  const suspectScore = () => Math.min(60, 30 + 10 * Math.min(weakHit.length, 2) + (ci.clients.length ? 10 : 0));
  if (ak.kind === 'unknown' && hasStaffProfile(item)) {
    reasons.push('作者有媒體自家記者頁');
    return finish('editorial', 10, ci);
  }
  if (ak.kind === 'org-weak') {
    reasons.push(`作者疑似機構（${ak.part}）`);
    return finish('suspect', suspectScore(), ci);
  }
  if (item.authorProvided !== false) {
    if (ak.kind === 'unknown' || ak.kind === 'none') {
      reasons.push(ak.kind === 'none' ? '無署名' : '作者不在已知記者名單');
      return finish('suspect', suspectScore(), ci, true);
    }
    if (ak.kind === 'team') {
      reasons.push('多人共同署名，待人工確認');
      return finish('suspect', 30, ci);
    }
  } else if (ci.clients.length || weakHit.length >= 2) {
    reasons.push(`不吐作者的來源：${ci.clients.length ? '命中客戶 ' + ci.clients[0].client : ''}${weakHit.length >= 2 ? ' 弱訊號 ' + weakHit.join('、') : ''}`);
    return finish('suspect', suspectScore(), ci);
  }
  reasons.push(ak.kind === 'reprint' ? '轉載' : ak.kind === 'own-unit' ? '媒體自家單位' : ak.kind === 'journalist' ? (ak.auto ? '自動歸為記者' : '已確認記者') : '無可疑訊號');
  return finish('editorial', 10, ci);

  function finish(verdict, score, ciIn, pendingAuthor = false) {
    const c = ciIn || matchClients(item, ctx.clients, { sponsored: verdict === 'sponsored' });
    return {
      verdict,
      score,
      reasons,
      industries: c.industries,
      clients: [...new Set(c.clients.map((x) => x.client))],
      weak: signals.weakMarks.filter((m) => termIn(markText, m)),
      pendingAuthor: pendingAuthor && ak.kind === 'unknown' ? author : null,
    };
  }
}

/** 決定是否收錄：一般報導不收，但 keepEditorialIndustries 的例外留下 */
export function shouldKeep(c, settings) {
  if (c.verdict !== 'editorial') return true;
  return c.industries.some((i) => (settings.keepEditorialIndustries || []).includes(i));
}

// ---------- 閘門 ----------
export function gate(item) {
  if (!item || !item.url) return '無網址';
  if (/\.(jpe?g|png|gif|webp|svg|pdf|mp4)(\?|#|$)/i.test(item.url)) return '圖片/PDF 網址';
  if (!norm(item.title)) return '無標題';
  return null;
}

// ---------- 視窗 ----------
export function inWindow(date, days, now = Date.now()) {
  if (!date) return true; // 日期不詳（品牌專輯）保留
  const t = Date.parse(date);
  if (Number.isNaN(t)) return true;
  return now - t <= days * 86400e3 && t <= now + 86400e3;
}


export const idOf = (url) => {
  try {
    const u = new URL(url);
    u.hash = '';
    for (const k of [...u.searchParams.keys()]) if (/^utm_|^fbclid$|^gclid$/.test(k)) u.searchParams.delete(k);
    return (u.host + u.pathname.replace(/\/$/, '') + (u.search || '')).toLowerCase();
  } catch {
    return url;
  }
};

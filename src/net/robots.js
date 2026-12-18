// robots.txt：每站每天最多抓一次，結果存 D1。規則解讀比照 Google：4xx 視為全開、5xx 視為全關。
const mem = new Map();
const DAY = 86400e3;

export function parseRobots(txt) {
  const groups = [];
  let cur = null;
  let lastWasAgent = false;
  for (const raw of (txt || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const val = m[2].trim();
    if (key === 'user-agent') {
      if (!lastWasAgent) groups.push((cur = { agents: [], rules: [] }));
      cur.agents.push(val.toLowerCase());
      lastWasAgent = true;
    } else {
      lastWasAgent = false;
      if (cur && (key === 'allow' || key === 'disallow')) cur.rules.push({ allow: key === 'allow', path: val });
    }
  }
  // 只取適用所有爬蟲（*）的群組；本系統不冒充任何特定爬蟲
  const rules = groups.filter((g) => g.agents.includes('*')).flatMap((g) => g.rules);
  return rules; // 空白的 Disallow 代表全開，allowedBy 會略過空路徑
}

const toRe = (p) =>
  new RegExp('^' + p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));

export function allowedBy(rules, pathAndQuery) {
  let best = null;
  for (const r of rules) {
    if (!r.path) continue;
    if (toRe(r.path).test(pathAndQuery) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
  }
  return best ? best.allow : true;
}

/** 上一次 robotsAllows 對此網域的判斷：allow／deny（明確禁止或轉址不合規）／unknown（暫時取不到） */
export function robotsState(u) {
  const rec = mem.get(`robots:${u.hostname}`);
  if (!rec) return 'unknown';
  return rec.unknown ? 'unknown' : rec.deny ? 'deny' : 'allow';
}

export async function robotsAllows(rt, u) {
  const key = `robots:${u.hostname}`;
  let rec = mem.get(key);
  if (!rec && rt.db) rec = await rt.db.getState(key);
  if (!rec || Date.now() - rec.at > DAY) {
    rec = { at: Date.now(), rules: [], deny: false };
    try {
      // 轉址照 RFC 9309 最多跟 5 跳，但每跳都要是 https 且在白名單內；轉到白名單外或超過跳數，當作不允許
      let cur = `https://${u.hostname}/robots.txt`;
      let settled = false;
      for (let hop = 0; hop <= 5; hop++) {
        const res = await fetch(rt.rewrite ? rt.rewrite(cur) : cur, { headers: { 'user-agent': rt.settings.userAgent }, redirect: 'manual' });
        rt.stats.requests = (rt.stats.requests || 0) + 1;
        if (res.status >= 300 && res.status < 400) {
          res.body?.cancel();
          const next = new URL(res.headers.get('location') || '', cur);
          if (next.protocol !== 'https:' || (next.port && next.port !== '443') || next.username || next.password || !rt.settings.allowedHosts.includes(next.hostname.toLowerCase())) break;
          cur = next.toString();
          continue;
        }
        settled = true;
        if (res.ok) rec.rules = parseRobots(await res.text());
        else if (res.status >= 500) rec.deny = rec.unknown = true;
        else res.body?.cancel();
        break;
      }
      if (!settled) rec.deny = true;
    } catch {
      rec.deny = rec.unknown = true; // 連不上就當作今天不抓，明天再試（unknown：不是明確禁止）
    }
    mem.set(key, rec);
    if (rt.db) await rt.db.setState(key, rec);
  }
  mem.set(key, rec);
  if (rec.deny) return false;
  return allowedBy(rec.rules, u.pathname + u.search);
}

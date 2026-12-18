// 產業雷達的規則判定：客戶、產業、類型、重要性。AI 只寫摘要，這些欄位由規則決定，
// 不讓模型自己「認」客戶，避免把沒提到的公司掛上去。
const isAscii = (s) => /^[\x20-\x7e]+$/.test(s);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 名稱或別名出現在文字裡就算；英文別名要整字比對 */
export function matchClients(text, clients) {
  const t = text || '';
  const out = [];
  for (const c of clients) {
    const names = [c.name, ...(c.aliases || [])].filter(Boolean);
    const hit = names.some((n) => (isAscii(n) ? new RegExp(`(^|[^A-Za-z])${esc(n)}([^A-Za-z]|$)`, 'i').test(t) : t.includes(n)));
    if (hit) out.push(c.name);
  }
  return out;
}

/** 產業：來源固定產業 > 比對到的客戶產業 > 關鍵字最多的產業 */
export function industryOf(text, cfg, { sourceIndustry, clientNames = [] } = {}) {
  if (sourceIndustry) return sourceIndustry;
  const byClient = clientNames.map((n) => cfg.clients.find((c) => c.name === n)?.industry).filter(Boolean);
  if (byClient.length) return byClient[0];
  let best = '';
  let max = 0;
  for (const [ind, words] of Object.entries(cfg.industries)) {
    const n = words.filter((w) => text.includes(w)).length;
    if (n > max) [best, max] = [ind, n];
  }
  return best;
}

export function typeOf(source, text, cfg) {
  if (cfg.eventKeywords.some((w) => text.includes(w))) return '活動';
  return source.kind === 'news' ? '新聞' : '官方消息';
}

export function importanceOf(text, clientNames, cfg) {
  if (clientNames.length) return '高';
  return cfg.highKeywords.some((w) => text.includes(w)) ? '高' : '一般';
}

/** 一般新聞或範圍很廣的政府來源，要提到客戶或產業關鍵字才收 */
export function relevant(text, source, cfg) {
  if (!source.requireMatch) return true;
  if (matchClients(text, cfg.clients).length) return true;
  return Object.values(cfg.industries).some((words) => words.some((w) => text.includes(w)));
}

/** 判定：官方或政府來源本身發布＝已確認；媒體報導＝一般報導 */
export const verdictOf = (source) => (source.kind === 'news' ? '一般報導' : '已確認');

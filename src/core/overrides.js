// 人工更正：業務或主管把誤判改正、補上廣告主。純函式，Workers 與測試共用。
// 更正存在 D1 overrides 表，judge() 每次判定都先跑規則、再套更正，所以每日掃描與全庫重判都會沿用。
import { canonical, resolveAdvertiser } from './advertisers.js';

export const VERDICT_LABEL = { sponsored: '確定廣編', exec: '高層專訪', suspect: '疑似廣編', editorial: '一般報導' };
const LEDGER_VERDICTS = new Set(['sponsored', 'exec']);
const day = (iso) => (iso ? String(iso).slice(0, 10) : '');

/** 「國泰金控、國泰人壽」→ ['國泰金控', '國泰人壽']；去掉公司型態字尾、去重，最多 5 家 */
export function splitAdvertisers(s) {
  return [...new Set(String(s || '').split(/[、,，;；/／\n]+/).map(canonical).filter((x) => x && x.length <= 60))].slice(0, 5);
}

/**
 * 把更正套到規則判定結果上。判定改掉時依據第一行註明誰在何時改成什麼、原本規則判什麼，規則依據保留在後面對照。
 * @param c   classify() 的結果
 * @param ov  overrides 列 { verdict, advertiser, note, by_user, at }
 */
export function applyOverride(c, ov) {
  if (!ov || (!ov.verdict && !ov.advertiser)) return c;
  const rules = (c.reasons || []).filter((r) => !r.startsWith('人工'));
  const who = `${ov.by_user || '未知'}${ov.at ? '，' + day(ov.at) : ''}`;
  const head = [];
  if (ov.verdict) head.push(`人工更正為${VERDICT_LABEL[ov.verdict]}（${who}）`);
  if (ov.advertiser) head.push(`人工指定廣告主：${splitAdvertisers(ov.advertiser).join('、')}${ov.verdict ? '' : `（${who}）`}`);
  if (ov.note) head.push(`說明：${ov.note}`);
  if (ov.verdict && ov.verdict !== c.verdict) head.push(`系統原判：${VERDICT_LABEL[c.verdict] || c.verdict}`);
  if (!ov.verdict) return { ...c, reasons: [...head, ...rules] };
  return { ...c, verdict: ov.verdict, score: ov.verdict === 'editorial' ? 0 : 100, reasons: [...head, ...rules], pendingAuthor: null, manual: true };
}

/**
 * 人工指定的廣告主 → 帳本列。只有確定廣編、高層專訪進帳本。
 * 有 ctx 時套同一份別名表與客戶名單（「北科大」記成「國立臺北科技大學」）；人工寫的名稱即使像人名也照記
 */
export function overrideAdvertisers(row, ov, idx, ctx = null) {
  if (!ov?.advertiser || !LEDGER_VERDICTS.has(row.verdict)) return null;
  const topic = (row.industries || [])[0] || null;
  const out = new Map();
  for (const name of splitAdvertisers(ov.advertiser)) {
    const r = (ctx && resolveAdvertiser(name, ctx, idx)) || { advertiser: name, isClient: idx.has(name), industry: idx.get(name) || null };
    if (!out.has(r.advertiser)) out.set(r.advertiser, { ...r, industry: r.industry || topic });
  }
  return [...out.values()];
}

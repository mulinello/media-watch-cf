// 輸入驗證：API 收到的內容在寫進 D1 前都要過這裡。
// 去掉控制字元（換行、NUL 等），避免寫進名冊後污染判定
// eslint-disable-next-line no-control-regex
export const clean = (s, max) => (typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max) : '');

export function validateClients(c) {
  if (!c || !Array.isArray(c.industries) || c.industries.length > 30) return '格式錯誤：需要 industries 陣列';
  for (const ind of c.industries) {
    if (!clean(ind.name, 20) || !Array.isArray(ind.clients) || ind.clients.length > 500) return `產業格式錯誤：${ind.name}`;
    for (const cl of ind.clients) {
      if (!clean(cl.name, 40)) return '客戶名稱不可空白';
      if (cl.name.length < 2) return `客戶名稱太短，容易誤判：${cl.name}`;
      if (cl.aliases && (!Array.isArray(cl.aliases) || cl.aliases.some((a) => typeof a !== 'string' || a.length > 40))) return `別名格式錯誤：${cl.name}`;
    }
  }
  return null;
}


const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const cleanDay = (s) => (typeof s === 'string' && DAY.test(s) ? s : null);
/** 只收 https 網址，其餘一律丟掉（避免 javascript: 之類寫進畫面） */
export const cleanUrl = (s) => {
  const v = clean(s, 1000);
  try {
    return v && new URL(v).protocol === 'https:' ? v : null;
  } catch {
    return null;
  }
};
/** 多行文字：保留換行與 tab，去掉其他控制字元 */
// eslint-disable-next-line no-control-regex
export const cleanText = (s, max) => (typeof s === 'string' ? s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max) : '');
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const cleanEmail = (s) => {
  const v = clean(s, 200).toLowerCase();
  return EMAIL.test(v) ? v : null;
};
export const oneOf = (v, list, dflt) => (list.includes(v) ? v : dflt);
export const strList = (a, max, len) => (Array.isArray(a) ? a.map((x) => clean(x, len)).filter(Boolean).slice(0, max) : []);

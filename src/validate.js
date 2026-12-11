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


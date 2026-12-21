// 儀表板下鑽：點數字跳到搜尋頁，帶好判定、期間、媒體、廣告主、產業。
// 值先編碼兩次：main.js 依 / 切段後解碼一次，搜尋頁再以 URLSearchParams 解一次，
// 名稱裡有 & = / 也不會被切開。
const enc = (v) => encodeURIComponent(encodeURIComponent(String(v)));

export function searchHref({ verdict = ['sponsored'], from, to, range, source, advertiser, industry, author } = {}) {
  const parts = [`verdict=${[].concat(verdict).join(',')}`];
  if (from) parts.push(`from=${from}`);
  if (to) parts.push(`to=${to}`);
  if (source) parts.push(`source=${enc([].concat(source).join(','))}`);
  if (advertiser) parts.push(`advertiser=${enc(advertiser)}`);
  if (industry) parts.push(`industry=${enc(industry)}`);
  if (author) parts.push(`author=${enc(author)}`);
  if (range !== undefined && !from) parts.push(`range=${enc(range)}`);
  return `#search/${parts.join('&')}`;
}

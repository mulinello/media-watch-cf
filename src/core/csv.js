/**
 * CSV 欄位：加雙引號並跳脫；以 = + - @ Tab CR 開頭的文字前面加單引號，
 * 換行開頭也算，避免 Excel、Google 試算表把它當公式執行（CSV injection）。數字不處理。
 */
export function csvCell(v) {
  let s = String(v ?? '');
  if (typeof v !== 'number' && /^[=+\-@\t\r\n]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

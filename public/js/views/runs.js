// 執行紀錄：近 14 天每家每階段的數字與警告，排查被擋或漏抓用
import { el, td, table, empty } from '../dom.js';
import { api } from '../api.js';

const STAGE = { discover: '找新網址', fetch: '抓取判定', finalize: '收尾日報', reclassify: '全庫重判', backfill: '補摘要', dlq: '重試仍失敗' };
const KEYS = { listed: '清單', fresh: '新網址', items: '處理', stored: '寫入', kept: '收錄', miss: '不存在', errors: '錯誤', requests: '請求', bytes: '下載量', browserSeconds: '瀏覽器秒數', autoJournalist: '自動歸記者', pruned: '清除', line: 'LINE', total: '重判', changed: '判定改變', skipped: '略過', done: '完成', failed: '失敗', requeued: '重排', browserPages: '瀏覽器頁數', browserPageErrors: '單頁失敗', browserBlockedReq: '擋第三方請求', attempts: '重試次數' };

const fmt = (stats) =>
  Object.entries(stats)
    .filter(([k]) => KEYS[k])
    .map(([k, v]) => `${KEYS[k]} ${k === 'bytes' ? `${Math.round(v / 1024)} KB` : v}`)
    .join('　');

export default async function runs() {
  const rows = await api('/api/runs');
  const head = el('h2', {}, '執行紀錄（近 14 天）');
  if (!rows.length) return el('div', {}, head, empty('還沒有執行紀錄', '每日 09:00 自動掃描後會出現在這裡。'));
  const names = { storm: '風傳媒', bt: '今周刊', bw: '商業周刊', cw: '天下雜誌', wealth: '財訊', '*': '全部', 'radar:ai': '產業雷達 AI 摘要' };
  // 產業雷達的來源以「radar:來源代號」記錄，換成來源名稱
  const meta = rows.some((r) => String(r.source).startsWith('radar:')) ? await api('/api/radar/meta').catch(() => null) : null;
  for (const s of meta?.sources || []) names[`radar:${s.id}`] = `產業雷達・${s.name}`;
  return el(
    'div',
    {},
    head,
    table(
      ['日期', '媒體', '階段', '數字', '警告'],
      rows.map((r) =>
        el(
          'tr',
          {},
          td('日期', el('span', { class: 'num' }, `${r.day} ${new Date(r.at).toLocaleTimeString('zh-TW', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', hour12: false })}`), 'nowrap'),
          td('媒體', names[r.source] || r.source, 'nowrap'),
          td('階段', STAGE[r.stage] || r.stage, 'nowrap'),
          td('數字', el('span', { class: 'num' }, fmt(r.stats) || '—')),
          td('警告', r.warnings.length ? el('span', { class: 'inline-msg error' }, r.warnings.join('；')) : '—')
        )
      )
    )
  );
}

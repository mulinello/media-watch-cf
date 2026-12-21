// 冪等部署：lint 與單元測試 → 確保 D1 與佇列存在 → 把 D1 id 填進暫存設定 → 套用資料庫遷移 → 部署。
// Cloudflare Workers Builds 的部署指令設為 `npm run deploy`；本機也可用（需先 wrangler login）。
// 檢查沒過就停止（scripts/predeploy.mjs）：不動資料庫、不部署，正式站維持原版本。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const DB_NAME = 'media-watch';
const QUEUES = ['media-watch-jobs', 'media-watch-dlq']; // 第二個是失敗訊息留底用的 dead-letter queue
const wr = (args, opts = {}) => execFileSync('npx', ['wrangler', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...opts });

// 正式部署不得帶本機開發開關（DEV、DEV_ROLE、DEV_AUTH_EMAIL 會開啟免登入的測試身分）
// 解析 JSONC（去註解與結尾逗號，字串內的 // 保留）後檢查 vars，單行寫法也擋得到
function parseJsonc(src) {
  let out = '';
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '"') {
      let j = i + 1;
      while (j < src.length && src[j] !== '"') j += src[j] === '\\' ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j;
    } else if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && src[i + 1] === '*') {
      i = src.indexOf('*/', i + 2) + 1;
      if (i === 0) break;
    } else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}
const vars = parseJsonc(fs.readFileSync('wrangler.jsonc', 'utf8')).vars || {};
const bad = ['DEV', 'DEV_ROLE', 'DEV_AUTH_EMAIL', 'DEV_FETCH_ORIGIN'].filter((k) => k in vars);
if (bad.length) {
  console.error(`wrangler.jsonc 的 vars 不可含 ${bad.join('、')}，停止部署`);
  process.exit(1);
}

// 上線防護：lint 與單元測試必須通過，失敗時在動到 D1 之前就停下
try {
  execFileSync(process.execPath, ['scripts/predeploy.mjs'], { stdio: 'inherit' });
} catch {
  process.exit(1);
}

const dbs = JSON.parse(wr(['d1', 'list', '--json']));
let db = dbs.find((d) => d.name === DB_NAME);
if (!db) {
  console.log(`建立 D1：${DB_NAME}`);
  wr(['d1', 'create', DB_NAME]);
  db = JSON.parse(wr(['d1', 'list', '--json'])).find((d) => d.name === DB_NAME);
}
const queues = wr(['queues', 'list']);
for (const q of QUEUES) {
  // 用完整名稱比對，避免 media-watch-jobs 與 media-watch-jobs-x 之類互相誤判
  if (new RegExp(`(^|[^\\w-])${q}([^\\w-]|$)`, 'm').test(queues)) continue;
  console.log(`建立佇列：${q}`);
  wr(['queues', 'create', q]);
}
const cfg = fs.readFileSync('wrangler.jsonc', 'utf8').replace(`"database_name": "${DB_NAME}",`, `"database_name": "${DB_NAME}",\n      "database_id": "${db.uuid}",`);
fs.writeFileSync('wrangler.deploy.jsonc', cfg);
// 先套遷移再部署：新程式上線時資料表已經就緒
execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', DB_NAME, '--remote', '-c', 'wrangler.deploy.jsonc'], { stdio: 'inherit' });
execFileSync('npx', ['wrangler', 'deploy', '-c', 'wrangler.deploy.jsonc'], { stdio: 'inherit' });
console.log('部署完成');

// 冪等部署：確保 D1 與佇列存在 → 把 D1 id 填進暫存設定 → 部署 → 套用資料庫遷移。
// Cloudflare Workers Builds 的部署指令設為 `npm run deploy`；本機也可用（需先 wrangler login）。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const DB_NAME = 'media-watch';
const QUEUE = 'media-watch-jobs';
const wr = (args, opts = {}) => execFileSync('npx', ['wrangler', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...opts });

// 正式部署不得帶本機開發開關（DEV、DEV_ROLE、DEV_AUTH_EMAIL 會開啟免登入的測試身分）
const raw = fs.readFileSync('wrangler.jsonc', 'utf8');
const bad = ['DEV', 'DEV_ROLE', 'DEV_AUTH_EMAIL', 'DEV_FETCH_ORIGIN'].filter((k) => new RegExp(`^\\s*"${k}"\\s*:`, 'm').test(raw));
if (bad.length) {
  console.error(`wrangler.jsonc 的 vars 不可含 ${bad.join('、')}，停止部署`);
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
if (!queues.includes(QUEUE)) {
  console.log(`建立佇列：${QUEUE}`);
  wr(['queues', 'create', QUEUE]);
}
const cfg = fs.readFileSync('wrangler.jsonc', 'utf8').replace(`"database_name": "${DB_NAME}",`, `"database_name": "${DB_NAME}",\n      "database_id": "${db.uuid}",`);
fs.writeFileSync('wrangler.deploy.jsonc', cfg);
// 先套遷移再部署：新程式上線時資料表已經就緒
execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', DB_NAME, '--remote', '-c', 'wrangler.deploy.jsonc'], { stdio: 'inherit' });
execFileSync('npx', ['wrangler', 'deploy', '-c', 'wrangler.deploy.jsonc'], { stdio: 'inherit' });
console.log('部署完成');

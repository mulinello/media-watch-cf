// 存取控制：預設拒絕。
//   儀表板頁面：只接受 Cloudflare Access，登入方式設為 Google（免費方案 50 人以內）。
//     程式自己驗證 Cf-Access-Jwt-Assertion 的簽章、aud、到期時間，並比對 ALLOWED_EMAILS。
//   API：同上，另可用 ADMIN_TOKEN（Bearer）給排程工具或 AI 助理呼叫。
//   帳號與角色（多人使用版）：
//     ADMIN_EMAILS（wrangler.jsonc）永遠是管理者，不會被停權，避免把自己鎖在門外。
//     users 表（管理者在「團隊」頁維護）決定其他人的角色與停權。
//     ALLOWED_EMAILS 是改版前的名單：第一次登入時自動建為「業務」。
//   角色：admin 管理員（群組）全部權限，含逐筆操作紀錄；gm 總經理看全部業務；vp 副總經理看本部門業務；sales 業務只看自己。
let certCache = { at: 0, keys: [] };

const b64urlToBytes = (s) => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};
const b64urlJson = (s) => JSON.parse(new TextDecoder().decode(b64urlToBytes(s)));

async function accessKeys(team) {
  if (Date.now() - certCache.at < 3600e3 && certCache.keys.length) return certCache.keys;
  const r = await fetch(`https://${team}/cdn-cgi/access/certs`);
  if (!r.ok) throw new Error('取不到 Access 憑證');
  const { keys } = await r.json();
  certCache = { at: Date.now(), keys };
  return keys;
}

export async function verifyAccessJwt(token, env) {
  const [h, p, sig] = token.split('.');
  if (!h || !p || !sig) return null;
  const header = b64urlJson(h);
  const payload = b64urlJson(p);
  if (header.alg !== 'RS256') return null;
  const jwk = (await accessKeys(env.ACCESS_TEAM_DOMAIN)).find((k) => k.kid === header.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlToBytes(sig), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) return null;
  const aud = [].concat(payload.aud || []);
  if (!aud.includes(env.ACCESS_AUD)) return null;
  if (!payload.exp || payload.exp * 1000 < Date.now()) return null;
  if (payload.iss && payload.iss !== `https://${env.ACCESS_TEAM_DOMAIN}`) return null;
  return payload.email || payload.sub || 'access';
}

async function safeEqual(a, b) {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(a)), crypto.subtle.digest('SHA-256', enc.encode(b))]);
  const u = new Uint8Array(x);
  const v = new Uint8Array(y);
  let d = 0;
  for (let i = 0; i < u.length; i++) d |= u[i] ^ v[i];
  return d === 0;
}

/** ALLOWED_EMAILS：逗號分隔，可寫完整 email 或 @網域；未設定時交給 Access 政策決定 */
export function emailAllowed(email, list) {
  if (!list) return true;
  const e = String(email || '').toLowerCase();
  return list
    .split(',')
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean)
    .some((x) => (x.startsWith('@') ? e.endsWith(x) : e === x));
}

export const ROLES = ['admin', 'gm', 'vp', 'sales'];
// 副總經理、總經理：指派客戶、看所轄業務的客戶、提案、筆記與使用統計；不能管帳號、不能觸發掃描與重判
const RANK = { sales: 1, vp: 2, gm: 3, admin: 4 };
export const can = (u, need) => (RANK[u?.role] || 0) >= RANK[need];

const userCache = new Map(); // email → { at, u }
export function forgetUser(email) {
  userCache.delete(String(email || '').toLowerCase());
}

let legacyClaimed = false;

/**
 * email → { email, name, role } 或 { status, error }。查 D1。
 * 讀取用 30 秒快取；fresh＝true（寫入與管理端點）一律重查，停用或降級立即生效。
 */
export async function resolveUser(email, env, { fresh = false } = {}) {
  const e = String(email || '').toLowerCase();
  if (!e) return { status: 401, error: '登入資訊無效' };
  const hit = userCache.get(e);
  if (!fresh && hit && Date.now() - hit.at < 30e3) return hit.u;
  const isOwner = emailAllowed(e, env.ADMIN_EMAILS || '') && !!env.ADMIN_EMAILS;
  let u;
  if (!env.DB) {
    u = isOwner || emailAllowed(e, env.ALLOWED_EMAILS) ? { email: e, name: '', role: isOwner ? 'admin' : 'sales', dept: null } : { status: 403, error: `${e} 沒有使用權限` };
  } else {
    let row = await env.DB.prepare('SELECT email, name, role, dept, status FROM users WHERE email = ?').bind(e).first();
    if (isOwner) {
      if (!row || row.role !== 'admin' || row.status !== 'active') {
        await env.DB.prepare(
          `INSERT INTO users (email, name, role, status, created_at, created_by) VALUES (?, '', 'admin', 'active', ?, 'ADMIN_EMAILS')
           ON CONFLICT(email) DO UPDATE SET role = 'admin', status = 'active'`
        ).bind(e, new Date().toISOString()).run();
        row = { email: e, name: row?.name || '', role: 'admin', dept: row?.dept || null, status: 'active' };
      }
      // 改版前的共用收藏交給系統擁有者（ADMIN_EMAILS 第一位）。冪等，每個 isolate 只跑一次
      if (!legacyClaimed && e === String(env.ADMIN_EMAILS).split(',')[0].trim().toLowerCase()) {
        // 已收藏過同一篇的會被 IGNORE 留下，接著刪掉殘留
        await env.DB.batch([
          env.DB.prepare("UPDATE OR IGNORE user_saved SET user_email = ? WHERE user_email = '*legacy*'").bind(e),
          env.DB.prepare("DELETE FROM user_saved WHERE user_email = '*legacy*'"),
        ]);
        legacyClaimed = true;
      }
    } else if (!row && env.ALLOWED_EMAILS && emailAllowed(e, env.ALLOWED_EMAILS)) {
      await env.DB.prepare("INSERT OR IGNORE INTO users (email, name, role, status, created_at, created_by) VALUES (?, '', 'sales', 'active', ?, 'ALLOWED_EMAILS')")
        .bind(e, new Date().toISOString())
        .run();
      row = { email: e, name: '', role: 'sales', dept: null, status: 'active' };
    }
    if (!row) u = { status: 403, error: `${e} 沒有使用權限` };
    else if (row.status !== 'active') u = { status: 403, error: `${e} 已停用` };
    else u = { email: e, name: row.name || '', role: row.role, dept: row.dept || null };
  }
  userCache.set(e, { at: Date.now(), u });
  return u;
}

async function withRole(email, via, env, opt) {
  const u = await resolveUser(email, env, opt);
  if (!u.email) return u;
  return { user: u.email, name: u.name, role: u.role, dept: u.dept, via };
}

/** 儀表板頁面：只接受 Cloudflare Access（Google 登入），不接受 token */
export async function authenticatePage(req, env) {
  const dev = await devUser(req, env);
  if (dev) return dev;
  if (!(env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD)) return { status: 503, error: '尚未設定 Google 登入（Cloudflare Access）' };
  const jwt = req.headers.get('cf-access-jwt-assertion');
  if (!jwt) return { status: 401, error: '請先以 Google 帳號登入' };
  let user = null;
  try {
    user = await verifyAccessJwt(jwt, env);
  } catch {
    user = null;
  }
  if (!user) return { status: 401, error: '登入資訊無效，請重新登入' };
  return withRole(user, 'access', env);
}

/** 本機開發專用：DEV=1 且連線來自 localhost 才生效，正式網址不可能符合 */
function devUser(req, env, opt) {
  if (env.DEV !== '1') return null;
  const host = new URL(req.url).hostname;
  if (host !== 'localhost' && host !== '127.0.0.1') return null;
  // DEV_ROLE=header：端到端測試用，以 x-dev-email 指定帳號、照資料庫角色登入（各角色權限測試）。沒帶就走一般驗證
  if (env.DEV_ROLE === 'header') {
    const e = req.headers.get('x-dev-email');
    return e ? withRole(e, 'dev', env, opt) : null;
  }
  if (!env.DEV_AUTH_EMAIL) return null;
  // DEV_ROLE=db：照資料庫裡的帳號角色登入（測試主管、業務權限用）
  if (env.DEV_ROLE === 'db') return withRole(env.DEV_AUTH_EMAIL, 'dev', env, opt);
  return { user: env.DEV_AUTH_EMAIL, name: '本機開發', role: ROLES.includes(env.DEV_ROLE) ? env.DEV_ROLE : 'sales', via: 'dev' };
}

/** 回傳 { user } 或 { status, error }。opt.fresh：不用帳號快取 */
export async function authenticate(req, env, opt = {}) {
  const dev = await devUser(req, env, opt);
  if (dev) return dev;
  const accessOn = env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD;
  const tokenOn = env.ADMIN_TOKEN && env.ADMIN_TOKEN.length >= 32;
  if (!accessOn && !tokenOn) return { status: 503, error: '尚未設定存取保護（Cloudflare Access 或 32 字元以上的 ADMIN_TOKEN）' };
  const jwt = req.headers.get('cf-access-jwt-assertion');
  if (accessOn && jwt) {
    try {
      const user = await verifyAccessJwt(jwt, env);
      if (user) return await withRole(user, 'access', env, opt);
    } catch {
      /* 落到下一種方式 */
    }
  }
  const auth = req.headers.get('authorization') || '';
  if (tokenOn && auth.startsWith('Bearer ') && (await safeEqual(auth.slice(7), env.ADMIN_TOKEN))) return { user: 'token', name: 'API token', role: 'admin', via: 'token' };
  return { status: 401, error: '未授權' };
}

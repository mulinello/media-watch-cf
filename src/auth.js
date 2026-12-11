// 存取控制：預設拒絕。
//   儀表板頁面：只接受 Cloudflare Access，登入方式設為 Google（免費方案 50 人以內）。
//     程式自己驗證 Cf-Access-Jwt-Assertion 的簽章、aud、到期時間，並比對 ALLOWED_EMAILS。
//   API：同上，另可用 ADMIN_TOKEN（Bearer）給排程工具或 AI 助理呼叫。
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

/** 儀表板頁面：只接受 Cloudflare Access（Google 登入），不接受 token */
export async function authenticatePage(req, env) {
  const dev = devUser(req, env);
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
  if (!emailAllowed(user, env.ALLOWED_EMAILS)) return { status: 403, error: `${user} 沒有使用權限` };
  return { user, via: 'access' };
}

/** 本機開發專用：DEV=1 且連線來自 localhost 才生效，正式網址不可能符合 */
function devUser(req, env) {
  if (env.DEV !== '1' || !env.DEV_AUTH_EMAIL) return null;
  const host = new URL(req.url).hostname;
  return host === 'localhost' || host === '127.0.0.1' ? { user: env.DEV_AUTH_EMAIL, via: 'dev' } : null;
}

/** 回傳 { user } 或 { status, error } */
export async function authenticate(req, env) {
  const dev = devUser(req, env);
  if (dev) return dev;
  const accessOn = env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD;
  const tokenOn = env.ADMIN_TOKEN && env.ADMIN_TOKEN.length >= 32;
  if (!accessOn && !tokenOn) return { status: 503, error: '尚未設定存取保護（Cloudflare Access 或 32 字元以上的 ADMIN_TOKEN）' };
  const jwt = req.headers.get('cf-access-jwt-assertion');
  if (accessOn && jwt) {
    try {
      const user = await verifyAccessJwt(jwt, env);
      if (user && !emailAllowed(user, env.ALLOWED_EMAILS)) return { status: 403, error: `${user} 沒有使用權限` };
      if (user) return { user, via: 'access' };
    } catch {
      /* 落到下一種方式 */
    }
  }
  const auth = req.headers.get('authorization') || '';
  if (tokenOn && auth.startsWith('Bearer ') && (await safeEqual(auth.slice(7), env.ADMIN_TOKEN))) return { user: 'token', via: 'token' };
  return { status: 401, error: '未授權' };
}

// 存取控制：預設拒絕。兩種方式擇一或並用：
//   1. Cloudflare Access（免費方案 50 人以內）：驗證 Cf-Access-Jwt-Assertion 的簽章、aud、到期時間
//   2. ADMIN_TOKEN：給排程工具或 AI 助理用的 Bearer token（wrangler secret 設定）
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

/** 回傳 { user } 或 { status, error } */
export async function authenticate(req, env) {
  const accessOn = env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD;
  const tokenOn = env.ADMIN_TOKEN && env.ADMIN_TOKEN.length >= 32;
  if (!accessOn && !tokenOn) return { status: 503, error: '尚未設定存取保護（Cloudflare Access 或 32 字元以上的 ADMIN_TOKEN）' };
  const jwt = req.headers.get('cf-access-jwt-assertion');
  if (accessOn && jwt) {
    try {
      const user = await verifyAccessJwt(jwt, env);
      if (user) return { user };
    } catch {
      /* 落到下一種方式 */
    }
  }
  const auth = req.headers.get('authorization') || '';
  if (tokenOn && auth.startsWith('Bearer ') && (await safeEqual(auth.slice(7), env.ADMIN_TOKEN))) return { user: 'token' };
  return { status: 401, error: '未授權' };
}

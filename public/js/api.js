// API 呼叫。登入由 Cloudflare Access（Google）處理，瀏覽器自帶 Access cookie，不在前端存任何 token。
export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export async function api(path, body) {
  const r = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'content-type': 'application/json', accept: 'application/json' } : { accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',
    cache: 'no-store',
  });
  // Access 登入逾期時會被導向登入頁，回來的是 HTML
  if (r.redirected || (r.headers.get('content-type') || '').includes('text/html')) throw new ApiError(401, '登入已逾期，請重新整理頁面以 Google 登入');
  const ct = r.headers.get('content-type') || '';
  const data = ct.includes('json') ? await r.json() : await r.text();
  if (!r.ok) {
    const msg = { 401: '請重新整理頁面以 Google 登入', 403: '這個帳號沒有使用權限', 429: data.error }[r.status] || data.error || `HTTP ${r.status}`;
    throw new ApiError(r.status, msg);
  }
  return data;
}

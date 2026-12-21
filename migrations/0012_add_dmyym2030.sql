-- 2026-12-21 Stephen 指示新增帳號 dmyym2030@gmail.com，權限比照 gogococonut 等舊帳號（總經理 gm，看全部）。
-- 同時要在 Cloudflare Access 政策允許這個 Google 帳號，否則到不了登入後的畫面。
INSERT OR IGNORE INTO users (email, name, role, dept, status, created_at, created_by) VALUES
  ('dmyym2030@gmail.com', '', 'gm', NULL, 'active', '2026-12-21T00:00:00Z', 'seed');

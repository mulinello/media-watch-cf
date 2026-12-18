-- 多人使用版：帳號角色與部門、個人收藏、提案、客戶筆記、客戶分級與指派、使用紀錄

-- 帳號：管理員在「帳號管理」頁維護。wrangler.jsonc 的 ADMIN_EMAILS 永遠是管理員（避免把自己鎖在門外），
-- ALLOWED_EMAILS 裡的帳號第一次登入時自動建為業務。
-- 編制：admin 管理員（群組，可多人）／gm 總經理（看全部）／vp 副總經理（只看本部門）／sales 業務（只看自己）
CREATE TABLE IF NOT EXISTS users (
  email TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'sales' CHECK (role IN ('admin', 'gm', 'vp', 'sales')),
  dept TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  created_at TEXT NOT NULL,
  created_by TEXT,
  last_seen TEXT
);

-- 部門：副總經理只看得到同部門業務的客戶、提案、筆記與使用統計
CREATE TABLE IF NOT EXISTS departments (
  name TEXT PRIMARY KEY,
  sort INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO departments (name, sort) VALUES ('公傳', 1), ('企整', 2);

-- 收藏改成每人一份；舊的共用收藏搬給系統擁有者（ADMIN_EMAILS 第一位），首次登入時認領
CREATE TABLE IF NOT EXISTS user_saved (
  user_email TEXT NOT NULL,
  article_id TEXT NOT NULL,
  saved_at TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  PRIMARY KEY (user_email, article_id)
);
INSERT OR IGNORE INTO user_saved (user_email, article_id, saved_at, snapshot)
  SELECT '*legacy*', id, saved_at, snapshot FROM saved;

-- 提案機會：visibility team＝團隊都看得到，private＝只有建立者
CREATE TABLE IF NOT EXISTS proposals (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  client TEXT,
  industry TEXT,
  angle TEXT,
  next_step TEXT,
  status TEXT NOT NULL DEFAULT 'idea' CHECK (status IN ('idea', 'researching', 'pitched', 'won', 'lost', 'dropped')),
  due TEXT,
  owner TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'team' CHECK (visibility IN ('team', 'private')),
  sources TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_proposals_client ON proposals (client);
CREATE INDEX IF NOT EXISTS idx_proposals_owner ON proposals (owner);

-- 客戶筆記：只有本人看得到
CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  client TEXT NOT NULL,
  owner TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notes_owner_client ON notes (owner, client);

-- 客戶分級（與判定用的客戶名單分開存，多人同時改不互相覆蓋）。負責業務見 client_assign
CREATE TABLE IF NOT EXISTS client_meta (
  name TEXT PRIMARY KEY,
  industry TEXT,
  tier TEXT NOT NULL DEFAULT 'review' CHECK (tier IN ('key', 'prospect', 'review')),
  memo TEXT,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);

-- 初始分級：同事 prototype（2026-12-18 匯出）的重點客戶 21 家、潛在客戶 13 家。其餘客戶預設「待核對」
INSERT OR IGNORE INTO client_meta (name, industry, tier, updated_by, updated_at) VALUES
  ('國泰金控', '金融', 'key', 'seed', '2026-12-18T00:00:00Z'),
  ('國泰人壽', '保險', 'key', 'seed', '2026-12-18T00:00:00Z'),
  ('國泰世華', '金融', 'key', 'seed', '2026-12-18T00:00:00Z'),
  ('玉山金控', '金融', 'key', 'seed', '2026-12-18T00:00:00Z'),
  ('玉山人壽', '保險', 'key', 'seed', '2026-12-18T00:00:00Z'),
  ('玉山銀行', '金融', 'key', 'seed', '2026-12-18T00:00:00Z'),
  ('百達翡麗', '精品鐘錶', 'key', 'seed', '2026-12-18T00:00:00Z'),
  ('卡地亞', '精品鐘錶', 'key', 'seed', '2026-12-18T00:00:00Z'),
  ('鴻海', '半導體科技', 'key', 'seed', '2026-12-18T00:00:00Z'),
  ('江詩丹頓', '精品鐘錶', 'key', 'seed', '2026-12-18T00:00:00Z'),
  ('天晟醫院', '醫療', 'key', 'seed', '2026-12-18T00:00:00Z'),
  ('淡江大學', '學校', 'key', 'seed', '2026-12-18T00:00:00Z'),
  ('大亞電纜', '能源', 'key', 'seed', '2026-12-18T00:00:00Z'),
  ('永豐實', '傳產', 'key', 'seed', '2026-12-18T00:00:00Z'),
  ('永豐餘', '傳產', 'key', 'seed', '2026-12-18T00:00:00Z'),
  ('全聯', '通路', 'key', 'seed', '2026-12-18T00:00:00Z'),
  ('東吳大學', '學校', 'key', 'seed', '2026-12-18T00:00:00Z'),
  ('實踐大學', '學校', 'key', 'seed', '2026-12-18T00:00:00Z'),
  ('東海大學', '學校', 'key', 'seed', '2026-12-18T00:00:00Z'),
  ('銘傳大學', '學校', 'key', 'seed', '2026-12-18T00:00:00Z'),
  ('義守大學', '學校', 'key', 'seed', '2026-12-18T00:00:00Z'),
  ('台北101購物中心', '通路', 'prospect', 'seed', '2026-12-18T00:00:00Z'),
  ('金德爾全球大學', '學校', 'prospect', 'seed', '2026-12-18T00:00:00Z'),
  ('三井住友銀行', '金融', 'prospect', 'seed', '2026-12-18T00:00:00Z'),
  ('國立政治大學', '學校', 'prospect', 'seed', '2026-12-18T00:00:00Z'),
  ('內門野森動物學校', '學校', 'prospect', 'seed', '2026-12-18T00:00:00Z'),
  ('中山醫學大學附設醫院', '醫療', 'prospect', 'seed', '2026-12-18T00:00:00Z'),
  ('新呈工業', '傳產', 'prospect', 'seed', '2026-12-18T00:00:00Z'),
  ('邰利公司', '通路', 'prospect', 'seed', '2026-12-18T00:00:00Z'),
  ('東元電機', '能源', 'prospect', 'seed', '2026-12-18T00:00:00Z'),
  ('國泰產險', '保險', 'prospect', 'seed', '2026-12-18T00:00:00Z'),
  ('台積電', '半導體科技', 'prospect', 'seed', '2026-12-18T00:00:00Z'),
  ('高雄長庚紀念醫院', '醫療', 'prospect', 'seed', '2026-12-18T00:00:00Z'),
  ('國立高雄科技大學', '學校', 'prospect', 'seed', '2026-12-18T00:00:00Z');

-- 客戶指派：主管或管理者把客戶指派給業務。一家客戶可有一位主責（lead）與多位協同（support）
CREATE TABLE IF NOT EXISTS client_assign (
  client TEXT NOT NULL,
  user_email TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'lead' CHECK (role IN ('lead', 'support')),
  assigned_by TEXT NOT NULL,
  assigned_at TEXT NOT NULL,
  PRIMARY KEY (client, user_email)
);
CREATE INDEX IF NOT EXISTS idx_client_assign_user ON client_assign (user_email);

-- 使用紀錄：誰在什麼時候看了什麼、改了什麼（action 以 view. 開頭為瀏覽，其餘為異動）。
-- 管理員看逐筆紀錄；總經理、副總經理只看統計（副總經理限本部門）。筆記內容不寫進來，只記動作
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  user_email TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit (at);
CREATE INDEX IF NOT EXISTS idx_audit_user_at ON audit (user_email, at);

-- 示範組織（2026-12-18 Stephen 指示）：只有 Nomo 是真實業務，其餘業務與主管帳號為示範資料。
-- 葉陶聖（整傳部總經理）、郭燕蓉（副總經理）是真實主管，email 尚未提供，先用佔位帳號；拿到真實 email 後在「帳號」頁新增並停用佔位帳號。
-- 示範帳號一律 @example.com，無法登入；正式上線前在「帳號」頁停用即可。
INSERT OR IGNORE INTO users (email, name, role, dept, status, created_at, created_by) VALUES
  ('nomowho@gmail.com', 'Nomo', 'sales', '企整', 'active', '2026-12-18T00:00:00Z', 'seed'),
  -- 先前開放登入的同仁：權限比照總經理（Stephen 2026-12-18 指示）
  ('kiwiwamsn@gmail.com', 'Kiwi', 'gm', NULL, 'active', '2026-12-18T00:00:00Z', 'seed'),
  ('gogococonut@gmail.com', 'gogococonut', 'gm', NULL, 'active', '2026-12-18T00:00:00Z', 'seed'),
  ('estelle.chou@gmail.com', 'Estelle', 'gm', NULL, 'active', '2026-12-18T00:00:00Z', 'seed'),
  ('weitingwang13@gmail.com', '', 'gm', NULL, 'active', '2026-12-18T00:00:00Z', 'seed'),
  ('yeh.placeholder@example.com', '葉陶聖（整傳部總經理，待補 email）', 'gm', NULL, 'active', '2026-12-18T00:00:00Z', 'seed'),
  ('kuo.placeholder@example.com', '郭燕蓉（副總經理，待補 email）', 'vp', '企整', 'active', '2026-12-18T00:00:00Z', 'seed'),
  ('demo-vp@example.com', '示範副總（公傳）', 'vp', '公傳', 'active', '2026-12-18T00:00:00Z', 'seed'),
  ('demo-s1@example.com', '示範業務甲', 'sales', '企整', 'active', '2026-12-18T00:00:00Z', 'seed'),
  ('demo-s2@example.com', '示範業務乙', 'sales', '公傳', 'active', '2026-12-18T00:00:00Z', 'seed'),
  ('demo-s3@example.com', '示範業務丙', 'sales', '公傳', 'active', '2026-12-18T00:00:00Z', 'seed');

-- Nomo 的工作台（遠見業務情報戰情室）列出的重點與潛在客戶，主責都是 Nomo
INSERT OR IGNORE INTO client_assign (client, user_email, role, assigned_by, assigned_at)
  SELECT name, 'nomowho@gmail.com', 'lead', 'seed', '2026-12-18T00:00:00Z' FROM client_meta WHERE tier IN ('key', 'prospect') AND updated_by = 'seed';
-- 示範：幾家客戶加上示範業務當協同，方便看總表效果
INSERT OR IGNORE INTO client_assign (client, user_email, role, assigned_by, assigned_at) VALUES
  ('國泰金控', 'demo-s1@example.com', 'support', 'seed', '2026-12-18T00:00:00Z'),
  ('玉山金控', 'demo-s1@example.com', 'support', 'seed', '2026-12-18T00:00:00Z'),
  ('淡江大學', 'demo-s2@example.com', 'support', 'seed', '2026-12-18T00:00:00Z'),
  ('東吳大學', 'demo-s3@example.com', 'support', 'seed', '2026-12-18T00:00:00Z');

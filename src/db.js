// D1 存取層。所有 SQL 都用參數綁定，不拼字串。
import SIGNALS from '../config/signals.json' with { type: 'json' };
import CLIENTS from '../config/clients.json' with { type: 'json' };
import AUTHORS from '../config/authors.json' with { type: 'json' };
import { indexText, buildWhere, orderBy, ftsRowid, textHash } from './core/search.js';

const now = () => new Date().toISOString();
const twDay = (iso) => new Date(Date.parse(iso) + 8 * 3600e3).toISOString().slice(0, 10);
export const newId = () => crypto.randomUUID();
const J = (s, d) => {
  try {
    return s == null ? d : JSON.parse(s);
  } catch {
    return d;
  }
};

export class DB {
  constructor(d1) {
    this.d1 = d1;
  }

  async getState(key) {
    const r = await this.d1.prepare('SELECT value FROM state WHERE key = ?').bind(key).first();
    return r ? J(r.value, null) : null;
  }
  async setState(key, value) {
    await this.d1
      .prepare('INSERT INTO state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
      .bind(key, JSON.stringify(value), now())
      .run();
  }

  /** 回傳已存在的 id 集合；D1 單句參數上限 100，分批查 */
  /** 今周刊廣編還沒讀過「XX 提供」欄的（上線前收錄的舊文章），補讀用 */
  async sponsorBackfill(source, since, limit = 60) {
    const { results } = await this.d1
      .prepare("SELECT url, title, date, first_seen FROM articles WHERE source = ? AND (verdict = 'sponsored' OR (verdict = 'suspect' AND author LIKE '%整合傳播%')) AND sponsor IS NULL AND first_seen >= ? ORDER BY first_seen DESC LIMIT ?")
      .bind(source, since, limit)
      .all();
    return results.map((r) => ({ url: r.url, title: r.title, date: r.date, firstSeen: r.first_seen, source }));
  }
  async existingIds(ids) {
    const found = new Set();
    for (let i = 0; i < ids.length; i += 90) {
      const part = ids.slice(i, i + 90);
      const q = `SELECT id FROM articles WHERE id IN (${part.map(() => '?').join(',')})`;
      const { results } = await this.d1.prepare(q).bind(...part).all();
      for (const r of results) found.add(r.id);
    }
    return found;
  }

  async loadContext() {
    const { results } = await this.d1.prepare('SELECT name, status FROM authors').all();
    const by = (s) => results.filter((r) => r.status === s).map((r) => r.name);
    const clients = (await this.getState('clients')) || CLIENTS;
    const ov = await this.d1.prepare('SELECT article_id, verdict, advertiser, note, by_user, at FROM overrides').all();
    return {
      signals: SIGNALS,
      clients,
      overrides: new Map(ov.results.map((r) => [r.article_id, r])),
      authors: {
        sponsored: [...new Set([...(AUTHORS.sponsored || []), ...by('sponsored')])],
        journalist: [...new Set([...(AUTHORS.journalist || []), ...by('journalist')])],
        auto: by('auto'),
      },
    };
  }

  upsertStmt(a) {
    return this.d1
      .prepare(
        `INSERT INTO articles (id, source, url, title, author, author_url, date, summary, badge, zone, body_marks,
           verdict, score, reasons, industries, clients, pending_author, kept, first_seen, fetched_at, fts_hash, sponsor, archive)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET title=excluded.title, author=excluded.author, author_url=excluded.author_url,
           date=COALESCE(excluded.date, articles.date), summary=excluded.summary, badge=excluded.badge, zone=excluded.zone,
           body_marks=excluded.body_marks, verdict=excluded.verdict, score=excluded.score, reasons=excluded.reasons,
           industries=excluded.industries, clients=excluded.clients, pending_author=excluded.pending_author,
           kept=excluded.kept, fetched_at=excluded.fetched_at, fts_hash=excluded.fts_hash,
           sponsor=COALESCE(excluded.sponsor, articles.sponsor), archive=excluded.archive`
      )
      .bind(
        a.id,
        a.source,
        a.url,
        a.title || '',
        a.author || '',
        a.authorUrl || '',
        a.date || null,
        a.summary || '',
        a.badge || null,
        a.zone ? 1 : 0,
        JSON.stringify(a.bodyMarks || []),
        a.verdict,
        a.score || 0,
        JSON.stringify(a.reasons || []),
        JSON.stringify(a.industries || []),
        JSON.stringify(a.clients || []),
        a.pendingAuthor || null,
        a.kept ? 1 : 0,
        a.firstSeen || now(),
        now(),
        a.ftsHash || null,
        a.sponsor || null,
        a.archive ? 1 : 0
      );
  }
  /** 帳本：先刪這篇的舊對應再寫新的，判定改變（例如降為一般報導）時自動移出 */
  ledgerStmts(a) {
    if (!Array.isArray(a.advertisers)) return [];
    const id = a.id;
    const month = String(a.date || a.firstSeen || now()).slice(0, 7);
    // 沒有發布日期的文章用第一次看到的台北日期（每日掃描，誤差一天內），不要退回月初；
    // 否則檔期推估會把月中收錄的文章當成月初，進行中的檔期被判成已結束
    return [
      this.d1.prepare('DELETE FROM ledger WHERE article_id = ?').bind(id),
      ...a.advertisers.map((x) =>
        this.d1
          .prepare('INSERT OR REPLACE INTO ledger (article_id, advertiser, is_client, industry, source, verdict, month, date, title, url) VALUES (?,?,?,?,?,?,?,?,?,?)')
          // 沒有發布日期的文章用第一次看到的台北日期（每日掃描，誤差一天內），不要退回月初
          .bind(id, x.advertiser, x.isClient ? 1 : 0, x.industry, a.source, a.verdict, month, a.date || twDay(a.firstSeen || now()), (a.title || '').slice(0, 200), a.url)
      ),
    ];
  }
  /** 全文索引：用 id 雜湊出的 rowid 刪舊列再寫新列，不必掃整個索引 */
  ftsStmts(id, terms) {
    const rid = ftsRowid(id);
    return [this.d1.prepare('DELETE FROM articles_fts WHERE rowid = ?').bind(rid), this.d1.prepare('INSERT INTO articles_fts (rowid, id, terms) VALUES (?, ?, ?)').bind(rid, id, terms)];
  }
  async upsertMany(rows) {
    if (!rows.length) return;
    // 以文章為單位分批：同一篇的文章列、帳本、雜湊與全文索引一定在同一個 batch（同一個交易）
    const groups = rows.map((r) => {
      const terms = indexText(r);
      const h = textHash(terms);
      // 內容（標題、摘要、作者、產業、客戶、廣告主）沒變就不重寫索引
      const fts = r.ftsHash === h ? [] : this.ftsStmts(r.id, terms);
      r.ftsHash = h;
      return [this.upsertStmt(r), ...this.ledgerStmts(r), ...fts];
    });
    let cur = [];
    for (const g of groups) {
      if (cur.length && cur.length + g.length > 100) await this.d1.batch(cur), (cur = []);
      cur.push(...g);
    }
    if (cur.length) await this.d1.batch(cur);
  }

  /** 這批文章目前的人工更正（寫回前重讀用） */
  async overridesFor(ids) {
    const map = new Map();
    for (let i = 0; i < ids.length; i += 90) {
      const part = ids.slice(i, i + 90);
      const { results } = await this.d1.prepare(`SELECT article_id, verdict, advertiser, note, by_user, at FROM overrides WHERE article_id IN (${part.map(() => '?').join(',')})`).bind(...part).all();
      for (const r of results) map.set(r.article_id, r);
    }
    return map;
  }

  /** 依 id 順序分頁讀文章（全庫重判用） */
  async articlesAfter(afterId, limit) {
    const { results } = await this.d1.prepare('SELECT * FROM articles WHERE id > ? ORDER BY id LIMIT ?').bind(afterId, limit).all();
    return results.map((r) => this.rowToItem(r));
  }
  async countArticles() {
    return (await this.d1.prepare('SELECT COUNT(*) AS n FROM articles').first())?.n || 0;
  }

  /** 帳本彙總：依廣告主、媒體、月份分組 */
  async ledgerGroups() {
    const { results } = await this.d1
      .prepare(
        `SELECT advertiser, MAX(is_client) AS is_client, MAX(industry) AS industry, source, month, COUNT(*) AS n,
           MIN(COALESCE(date, month)) AS first, MAX(COALESCE(date, month)) AS last
         FROM ledger GROUP BY advertiser, source, month LIMIT 20000`
      )
      .all();
    return results;
  }
  /** 統計用：期間內的帳本列（day 取文章日期，沒有就用月份第一天） */
  async ledgerRange(from, to) {
    const { results } = await this.d1
      .prepare(
        `SELECT article_id, advertiser, is_client, industry, source, verdict, substr(COALESCE(date, month || '-01'), 1, 10) AS day
         FROM ledger WHERE substr(COALESCE(date, month || '-01'), 1, 10) BETWEEN ? AND ? LIMIT 50000`
      )
      .bind(from, to)
      .all();
    return results;
  }
  /** 檔期推估用：某日之後（或某家廣告主全部）的帳本列，未辨識廣告主的列不取 */
  async ledgerForCampaigns({ since = null, advertiser = null, limit = 8000 } = {}) {
    const where = ["advertiser <> ''"];
    const args = [];
    if (advertiser) where.push('advertiser = ?'), args.push(advertiser);
    if (since) where.push("substr(COALESCE(date, month || '-01'), 1, 10) >= ?"), args.push(since);
    const { results } = await this.d1
      .prepare(`SELECT advertiser, is_client, industry, source, verdict, date, month, title, url FROM ledger WHERE ${where.join(' AND ')} LIMIT ?`)
      .bind(...args, limit)
      .all();
    return results;
  }
  /** 總覽用：某日之後的帳本列（含未辨識廣告主的列） */
  async ledgerSince(since, limit = 20000) {
    const { results } = await this.d1
      .prepare("SELECT article_id, advertiser, is_client, industry, source, verdict, date, month FROM ledger WHERE substr(COALESCE(date, month || '-01'), 1, 10) >= ? LIMIT ?")
      .bind(since, limit)
      .all();
    return results;
  }
  /** 每家廣告主全庫的首末出現日 */
  async advertiserSpans() {
    const { results } = await this.d1
      .prepare("SELECT advertiser, MAX(is_client) AS is_client, MIN(COALESCE(date, month || '-01')) AS first, MAX(COALESCE(date, month || '-01')) AS last FROM ledger WHERE advertiser <> '' GROUP BY advertiser LIMIT 5000")
      .all();
    return results;
  }
  /** 系統開始收錄的日期：第一次算出後存進 state，文章過期刪除後也不會往後跑 */
  async coverageStart() {
    const saved = await this.getState('coverage:start');
    if (saved?.day) return saved.day;
    const r = await this.d1.prepare('SELECT MIN(first_seen) AS t FROM articles').first();
    if (!r?.t) return null;
    const day = new Date(Date.parse(r.t) + 8 * 3600e3).toISOString().slice(0, 10);
    await this.setState('coverage:start', { day });
    return day;
  }
  async ledgerArticles(advertiser, limit = 100) {
    const { results } = await this.d1
      .prepare('SELECT source, verdict, date, month, title, url FROM ledger WHERE advertiser = ? AND advertiser <> \'\' ORDER BY COALESCE(date, month) DESC LIMIT ?')
      .bind(advertiser, limit)
      .all();
    return results;
  }

  rowToItem(r) {
    return {
      id: r.id,
      source: r.source,
      url: r.url,
      title: r.title,
      author: r.author,
      authorUrl: r.author_url,
      // 財訊前台不給作者、風傳媒品牌專輯是活動網站：重判時要沿用「不吐作者」的判法
      authorProvided: !(r.source === 'wealth' || /events\.storm\.mg/.test(r.url)),
      date: r.date,
      summary: r.summary,
      badge: r.badge,
      zone: !!r.zone,
      bodyMarks: J(r.body_marks, []),
      verdict: r.verdict,
      score: r.score,
      reasons: J(r.reasons, []),
      industries: J(r.industries, []),
      clients: J(r.clients, []),
      pendingAuthor: r.pending_author,
      kept: !!r.kept,
      firstSeen: r.first_seen,
      ftsHash: r.fts_hash || null,
      sponsor: r.sponsor ?? null,
      archive: !!r.archive,
    };
  }

  async hits({ days = 30, limit = 2000 } = {}) {
    const since = new Date(Date.now() - days * 86400e3).toISOString();
    const { results } = await this.d1
      .prepare('SELECT * FROM articles WHERE kept = 1 AND archive = 0 AND (date IS NULL OR date >= ?) ORDER BY date DESC LIMIT ?')
      .bind(since, limit)
      .all();
    return results.map((r) => this.rowToItem(r));
  }

  async newSince(iso) {
    const { results } = await this.d1
      .prepare("SELECT * FROM articles WHERE kept = 1 AND archive = 0 AND verdict != 'editorial' AND first_seen >= ? ORDER BY score DESC LIMIT 200")
      .bind(iso)
      .all();
    return results.map((r) => this.rowToItem(r));
  }

  /** 文章 id → 廣告主（帳本第一筆）；通知摘要用 */
  async advertisersOf(ids) {
    const out = {};
    for (let i = 0; i < ids.length; i += 50) {
      const part = ids.slice(i, i + 50);
      const { results } = await this.d1.prepare(`SELECT article_id, advertiser FROM ledger WHERE article_id IN (${part.map(() => '?').join(',')})`).bind(...part).all();
      for (const r of results) out[r.article_id] ||= r.advertiser;
    }
    return out;
  }

  async pendingAuthors({ days = 30, limit = 200 } = {}) {
    const since = new Date(Date.now() - days * 86400e3).toISOString();
    const { results } = await this.d1
      .prepare(
        // MAX(first_seen) 讓 SQLite 從最新一篇取標題、網址與作者頁（裸欄位取自同一列）
        `SELECT a.pending_author AS name, a.source AS source, COUNT(*) AS n, MAX(a.first_seen) AS last_seen, a.title AS sample, a.url AS url, a.author_url AS author_url
         FROM articles a LEFT JOIN authors s ON s.name = a.pending_author
         WHERE a.pending_author IS NOT NULL AND s.name IS NULL AND a.first_seen >= ?
         GROUP BY a.pending_author, a.source ORDER BY n DESC LIMIT ?`
      )
      .bind(since, limit)
      .all();
    return results;
  }

  async articlesByAuthor(name) {
    const { results } = await this.d1.prepare('SELECT * FROM articles WHERE author = ?').bind(name).all();
    return results.map((r) => this.rowToItem(r));
  }

  async setAuthor(name, status) {
    if (status === 'reset') await this.d1.prepare('DELETE FROM authors WHERE name = ?').bind(name).run();
    else
      await this.d1
        .prepare('INSERT INTO authors (name, status, updated_at) VALUES (?,?,?) ON CONFLICT(name) DO UPDATE SET status=excluded.status, updated_at=excluded.updated_at')
        .bind(name, status, now())
        .run();
  }

  /** 自動歸為記者：近 N 天同一作者 ≥ minArticles 篇、全部沒有強訊號、且尚未人工歸類 */
  async autoJournalistCandidates({ days, minArticles, sources }) {
    const since = new Date(Date.now() - days * 86400e3).toISOString();
    const { results } = await this.d1
      .prepare(
        `SELECT a.author AS name, COUNT(*) AS n,
           SUM(CASE WHEN a.verdict = 'sponsored' OR a.verdict = 'exec' THEN 1 ELSE 0 END) AS strong
         FROM articles a LEFT JOIN authors s ON s.name = a.author
         WHERE a.pending_author IS NOT NULL AND s.name IS NULL AND a.first_seen >= ?
           AND a.source IN (${sources.map(() => '?').join(',')})
         GROUP BY a.author HAVING n >= ? AND strong = 0`
      )
      .bind(since, ...sources, minArticles)
      .all();
    return results.map((r) => r.name);
  }

  /**
   * 一般報導與未收錄的文章 retentionDays 天後刪除（只用來判斷「看過沒」）；
   * 確定廣編、高層專訪、疑似廣編是搜尋的主體，保留 archiveDays 天（預設三年）。收藏過、人工更正過的不刪。
   * 先取出要刪的 id，再用 rowid 刪全文索引，避免掃整個索引。
   */
  async prune(retentionDays, archiveDays = 1095) {
    const cut = new Date(Date.now() - retentionDays * 86400e3).toISOString();
    const cutArchive = new Date(Date.now() - archiveDays * 86400e3).toISOString();
    // 每次最多 900 篇：選取 1 次＋每 90 篇 2 句刪除，共約 21 次查詢，壓在免費方案每次 50 次以內；沒刪完的隔天再刪
    const { results } = await this.d1
      .prepare(
        `SELECT id FROM articles WHERE id NOT IN (SELECT article_id FROM user_saved) AND id NOT IN (SELECT article_id FROM overrides)
           AND ((first_seen < ? AND (date IS NULL OR date < ?) AND (kept = 0 OR verdict = 'editorial'))
             OR (first_seen < ? AND (date IS NULL OR date < ?)))
         LIMIT 900`
      )
      .bind(cut, cut, cutArchive, cutArchive)
      .all();
    const ids = results.map((r) => r.id);
    const stmts = [];
    for (let i = 0; i < ids.length; i += 90) {
      const part = ids.slice(i, i + 90);
      const qs = part.map(() => '?').join(',');
      stmts.push(this.d1.prepare(`DELETE FROM articles_fts WHERE rowid IN (${qs})`).bind(...part.map(ftsRowid)));
      stmts.push(this.d1.prepare(`DELETE FROM articles WHERE id IN (${qs})`).bind(...part));
    }
    if (stmts.length) await this.d1.batch(stmts);
    await this.d1.prepare('DELETE FROM runs WHERE at < ?').bind(cut).run();
    // 使用紀錄保留三年
    await this.d1.prepare('DELETE FROM audit WHERE at < ?').bind(new Date(Date.now() - 1095 * 86400e3).toISOString()).run();
    return ids.length;
  }

  // ---------- 搜尋 ----------
  /**
   * @param f   parseFilters() 的篩選條件
   * @param q   parseQuery() 的查詢
   * @param facets 是否計算分面（各媒體、判定、產業篇數）。沒有關鍵字也沒有指定企業時，分面要掃全表，D1 免費方案每日讀取列數有限，所以省略
   */
  async search(f, q, { facets = true, count = true } = {}) {
    const w = buildWhere(f, q);
    // 廣告主直接在同一句帶出（每筆以 \u001f 分隔，前面一碼是否為客戶），不另外逐批查帳本，省查詢次數
    const [cnt, page] = await Promise.all([
      count ? this.d1.prepare(`SELECT COUNT(*) AS n FROM articles a WHERE ${w.sql}`).bind(...w.args).first() : null,
      this.d1
        .prepare(
          `SELECT a.*, o.verdict AS ov_verdict, o.advertiser AS ov_advertiser, o.note AS ov_note, o.by_user AS ov_by, o.at AS ov_at,
             (SELECT group_concat(l.is_client || l.advertiser, char(31)) FROM ledger l WHERE l.article_id = a.id AND l.advertiser <> '') AS adv_list
           FROM articles a LEFT JOIN overrides o ON o.article_id = a.id
           WHERE ${w.sql} ORDER BY ${orderBy(f)} LIMIT ? OFFSET ?`
        )
        .bind(...w.args, f.size, (f.page - 1) * f.size)
        .all(),
    ]);
    const results = page.results;
    let facetOut = null;
    if (facets) {
      // 媒體與判定的分面不套這兩個條件，讓使用者看得到切換後會有幾篇；產業條件照套，概覽比例才對得上
      const base = buildWhere({ ...f, sources: [], verdicts: [] }, q);
      const noInd = buildWhere({ ...f, sources: [], verdicts: [], industries: [] }, q);
      const [sv, ind, mon] = await Promise.all([
        this.d1.prepare(`SELECT a.source, a.verdict, COUNT(*) AS n FROM articles a WHERE ${base.sql} GROUP BY a.source, a.verdict`).bind(...base.args).all(),
        this.d1.prepare(`SELECT j.value AS industry, COUNT(*) AS n FROM articles a, json_each(a.industries) j WHERE ${noInd.sql} GROUP BY j.value ORDER BY n DESC LIMIT 30`).bind(...noInd.args).all(),
        // 月份分布（套用全部條件），給結果概覽的趨勢圖
        this.d1.prepare(`SELECT substr(COALESCE(a.date, a.first_seen), 1, 7) AS month, COUNT(*) AS n FROM articles a WHERE ${w.sql} GROUP BY month ORDER BY month DESC LIMIT 24`).bind(...w.args).all(),
      ]);
      facetOut = { sourceVerdict: sv.results, industries: ind.results, months: mon.results.reverse() };
    }
    return {
      total: count ? cnt?.n || 0 : null,
      items: results.map((r) => {
        const item = this.rowToItem(r);
        delete item.ftsHash;
        return {
          ...item,
          advertisers: (r.adv_list || '').split('\u001f').filter(Boolean).map((x) => ({ name: x.slice(1), isClient: x[0] === '1' })),
          override: r.ov_by ? { verdict: r.ov_verdict, advertiser: r.ov_advertiser, note: r.ov_note, by: r.ov_by, at: r.ov_at } : null,
        };
      }),
      facets: facetOut,
    };
  }
  async articleById(id) {
    const r = await this.d1.prepare('SELECT * FROM articles WHERE id = ?').bind(id).first();
    return r ? this.rowToItem(r) : null;
  }

  // ---------- 人工更正 ----------
  async getOverride(id) {
    return this.d1.prepare('SELECT * FROM overrides WHERE article_id = ?').bind(id).first();
  }
  /** keepNote：沿用資料庫當下的說明（同一句 UPSERT，兩人同時改也不會寫回舊說明） */
  async setOverride(id, { verdict = null, advertiser = null, note = null, keepNote = false }, by) {
    await this.d1
      .prepare(
        `INSERT INTO overrides (article_id, verdict, advertiser, note, by_user, at) VALUES (?,?,?,?,?,?)
         ON CONFLICT(article_id) DO UPDATE SET verdict = excluded.verdict, advertiser = excluded.advertiser,
           note = CASE WHEN ? THEN overrides.note ELSE excluded.note END, by_user = excluded.by_user, at = excluded.at`
      )
      .bind(id, verdict, advertiser, keepNote ? null : note, by, now(), keepNote ? 1 : 0)
      .run();
  }
  async clearOverride(id) {
    await this.d1.prepare('DELETE FROM overrides WHERE article_id = ?').bind(id).run();
  }
  /** 最近的更正（給「只看人工更正」以外的稽核用；不含內文） */
  async recentOverrides(limit = 100) {
    const { results } = await this.d1
      .prepare('SELECT o.*, a.title, a.source, a.url, a.verdict AS now_verdict FROM overrides o LEFT JOIN articles a ON a.id = o.article_id ORDER BY o.at DESC LIMIT ?')
      .bind(limit)
      .all();
    return results;
  }

  async logRun(day, source, stage, stats, warnings) {
    await this.d1
      .prepare('INSERT INTO runs (day, source, stage, at, stats, warnings) VALUES (?,?,?,?,?,?)')
      .bind(day, source, stage, now(), JSON.stringify(stats || {}), JSON.stringify(warnings || []))
      .run();
  }
  async runs(limitDays = 14) {
    const since = new Date(Date.now() - limitDays * 86400e3).toISOString().slice(0, 10);
    const { results } = await this.d1.prepare('SELECT * FROM runs WHERE day >= ? ORDER BY id DESC LIMIT 500').bind(since).all();
    return results.map((r) => ({ ...r, stats: J(r.stats, {}), warnings: J(r.warnings, []) }));
  }

  // ---------- 收藏（每人一份） ----------
  async saved(user) {
    const { results } = await this.d1.prepare('SELECT * FROM user_saved WHERE user_email = ? ORDER BY saved_at DESC').bind(user).all();
    return results.map((r) => ({ ...J(r.snapshot, {}), id: r.article_id, savedAt: r.saved_at }));
  }
  async save(user, id, remove) {
    if (remove) return this.d1.prepare('DELETE FROM user_saved WHERE user_email = ? AND article_id = ?').bind(user, id).run();
    const row = await this.d1.prepare('SELECT * FROM articles WHERE id = ?').bind(id).first();
    if (!row) return null;
    return this.d1
      .prepare('INSERT INTO user_saved (user_email, article_id, saved_at, snapshot) VALUES (?,?,?,?) ON CONFLICT DO NOTHING')
      .bind(user, id, now(), JSON.stringify(this.rowToItem(row)))
      .run();
  }
  /** 改版前的共用收藏，交給系統擁有者 */
  async claimLegacySaved(user) {
    await this.d1.prepare("UPDATE OR IGNORE user_saved SET user_email = ? WHERE user_email = '*legacy*'").bind(user).run();
  }

  // ---------- 帳號 ----------
  async getUser(email) {
    return this.d1.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
  }
  async listUsers() {
    const { results } = await this.d1.prepare('SELECT * FROM users ORDER BY status, role, email').all();
    return results;
  }
  /** also：要一起寫入的語句（例如操作紀錄），同一個交易 */
  async putUser({ email, name = '', role, dept = null, status = 'active' }, by, also = []) {
    const put = this.d1
      .prepare(
        `INSERT INTO users (email, name, role, dept, status, created_at, created_by) VALUES (?,?,?,?,?,?,?)
         ON CONFLICT(email) DO UPDATE SET name = excluded.name, role = excluded.role, dept = excluded.dept, status = excluded.status`
      )
      .bind(email, name, role, dept, status, now(), by);
    await this.d1.batch([put, ...also]);
  }
  async departments() {
    const { results } = await this.d1.prepare('SELECT name FROM departments ORDER BY sort, name').all();
    return results.map((r) => r.name);
  }
  async addDepartment(name) {
    await this.d1.prepare('INSERT OR IGNORE INTO departments (name, sort) VALUES (?, (SELECT COALESCE(MAX(sort), 0) + 1 FROM departments))').bind(name).run();
  }
  async touchUser(email) {
    await this.d1.prepare('UPDATE users SET last_seen = ? WHERE email = ?').bind(now(), email).run();
  }
  async countAdmins() {
    return (await this.d1.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND status = 'active'").first())?.n || 0;
  }

  // ---------- 操作紀錄 ----------
  /** 操作紀錄的 INSERT；要和異動同一個 batch（同一個交易）時用這個 */
  auditStmt(user, action, target, detail) {
    return this.d1
      .prepare('INSERT INTO audit (at, user_email, action, target, detail) VALUES (?,?,?,?,?)')
      .bind(now(), user, action, target == null ? null : String(target).slice(0, 200), detail == null ? null : JSON.stringify(detail).slice(0, 2000));
  }
  /** 同一個 batch 裡，前一句有改到資料才寫紀錄（changes() 看的是上一句） */
  auditIfChangedStmt(user, action, target, detail) {
    return this.d1
      .prepare('INSERT INTO audit (at, user_email, action, target, detail) SELECT ?,?,?,?,? WHERE changes() > 0')
      .bind(now(), user, action, target == null ? null : String(target).slice(0, 200), detail == null ? null : JSON.stringify(detail).slice(0, 2000));
  }
  async audit(user, action, target, detail) {
    await this.auditStmt(user, action, target, detail).run();
  }
  async auditLog({ user = null, days = 30, span = null, changesOnly = false, limit = 500 } = {}) {
    const where = ['at >= ?'];
    const args = [span ? new Date(Date.parse(`${span.from}T00:00:00+08:00`)).toISOString() : new Date(Date.now() - days * 86400e3).toISOString()];
    if (span) where.push('at < ?'), args.push(new Date(Date.parse(`${span.to}T00:00:00+08:00`) + 86400e3).toISOString());
    if (user) where.push('user_email = ?'), args.push(user);
    if (changesOnly) where.push("action NOT LIKE 'view.%'");
    const n = Math.min(Math.max(Math.trunc(Number(limit)) || 500, 1), 20000);
    const { results } = await this.d1.prepare(`SELECT * FROM audit WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`).bind(...args, n).all();
    return results.map((r) => ({ ...r, detail: J(r.detail, null) }));
  }
  /** 使用狀況：每人每種行為的次數、使用天數、最後使用時間，加上每日活躍人數與熱門搜尋字 */
  async usage(days, owners = null, span = null) {
    // span＝{ from, to }（台北日期）時改用起訖：起日 00:00 到迄日隔天 00:00（台北）
    const since = span ? new Date(Date.parse(`${span.from}T00:00:00+08:00`)).toISOString() : new Date(Date.now() - days * 86400e3).toISOString();
    const until = span ? new Date(Date.parse(`${span.to}T00:00:00+08:00`) + 86400e3).toISOString() : '9999';
    // 範圍名單以 JSON 傳一個參數，人數再多也不會超過 D1 每句 100 個參數
    const only = owners ? ' AND user_email IN (SELECT value FROM json_each(?))' : '';
    const oa = owners ? [JSON.stringify(owners)] : [];
    const day = "substr(datetime(at, '+8 hours'), 1, 10)";
    const [byAction, byDay, perDay, terms, users] = await Promise.all([
      this.d1.prepare(`SELECT user_email, action, COUNT(*) AS n, MAX(at) AS last FROM audit WHERE at >= ? AND at < ?${only} GROUP BY user_email, action`).bind(since, until, ...oa).all(),
      this.d1.prepare(`SELECT user_email, COUNT(DISTINCT ${day}) AS days FROM audit WHERE at >= ? AND at < ?${only} GROUP BY user_email`).bind(since, until, ...oa).all(),
      this.d1.prepare(`SELECT ${day} AS day, COUNT(DISTINCT user_email) AS users, COUNT(*) AS n FROM audit WHERE at >= ? AND at < ?${only} GROUP BY day ORDER BY day`).bind(since, until, ...oa).all(),
      this.d1.prepare(`SELECT target AS q, COUNT(*) AS n, COUNT(DISTINCT user_email) AS users FROM audit WHERE at >= ? AND at < ?${only} AND action = 'view.search' AND target IS NOT NULL GROUP BY target ORDER BY n DESC LIMIT 30`).bind(since, until, ...oa).all(),
      this.listUsers(),
    ]);
    const inScope = (e) => !owners || owners.includes(e);
    const people = new Map(users.filter((u) => inScope(u.email)).map((u) => [u.email, { email: u.email, name: u.name, role: u.role, dept: u.dept, status: u.status, lastSeen: u.last_seen, days: 0, actions: {}, last: null }]));
    for (const r of byAction.results) {
      let p = people.get(r.user_email);
      if (!p) people.set(r.user_email, (p = { email: r.user_email, name: '', role: null, status: 'removed', days: 0, actions: {}, last: null }));
      p.actions[r.action] = r.n;
      if (!p.last || r.last > p.last) p.last = r.last;
    }
    for (const r of byDay.results) if (people.get(r.user_email)) people.get(r.user_email).days = r.days;
    return { days: span ? Math.round((Date.parse(until) - Date.parse(since)) / 86400e3) : days, since, from: span?.from || null, to: span?.to || null, people: [...people.values()].sort((a, b) => (b.last || '').localeCompare(a.last || '')), perDay: perDay.results, terms: terms.results };
  }

  // ---------- 客戶分級 ----------
  async clientMeta() {
    const { results } = await this.d1.prepare('SELECT * FROM client_meta').all();
    return results;
  }
  async getClientMeta(name) {
    return this.d1.prepare('SELECT * FROM client_meta WHERE name = ?').bind(name).first();
  }
  /**
   * 部分更新：patch 裡沒有的欄位（undefined）保留原值；null 或空字串表示清空。
   * create＝true 時只新增，同名已存在回 'exists'。
   */
  async setClientMeta(name, patch, by, { create = false, audit = null, also = [] } = {}) {
    const has = (k) => patch[k] !== undefined;
    if (create) {
      // audit：auditIfChangedStmt，同一交易，有新增才留紀錄
      const [r] = await this.d1.batch([
        this.d1
          .prepare('INSERT OR IGNORE INTO client_meta (name, industry, tier, memo, updated_at, updated_by) VALUES (?,?,?,?,?,?)')
          .bind(name, patch.industry ?? null, patch.tier || 'review', patch.memo ?? null, now(), by),
        ...(audit ? [audit] : []),
      ]);
      return r.meta?.changes ? 'created' : 'exists';
    }
    const put = this.d1
      .prepare(
        `INSERT INTO client_meta (name, industry, tier, memo, updated_at, updated_by) VALUES (?1, ?2, COALESCE(?3, 'review'), ?4, ?5, ?6)
         ON CONFLICT(name) DO UPDATE SET
           industry = CASE WHEN ?7 THEN excluded.industry ELSE client_meta.industry END,
           tier = CASE WHEN ?8 THEN excluded.tier ELSE client_meta.tier END,
           memo = CASE WHEN ?9 THEN excluded.memo ELSE client_meta.memo END,
           updated_at = excluded.updated_at, updated_by = excluded.updated_by`
      )
      .bind(name, patch.industry ?? null, patch.tier ?? null, patch.memo ?? null, now(), by, has('industry') ? 1 : 0, has('tier') ? 1 : 0, has('memo') ? 1 : 0);
    await this.d1.batch([put, ...(audit ? [audit] : []), ...also]);
    return 'updated';
  }
  async isAssigned(client, email) {
    return !!(await this.d1.prepare('SELECT 1 FROM client_assign WHERE client = ? AND user_email = ?').bind(client, email).first());
  }

  // ---------- 客戶指派 ----------
  async assignments() {
    const { results } = await this.d1.prepare('SELECT * FROM client_assign ORDER BY client, role, user_email').all();
    return results;
  }
  /** role 為 null 表示取消指派；設為主責時，原本的主責改為協同（一家只有一位主責） */
  /**
   * scope：操作者管得到的人（null＝全部）。設主責時只有在「現任主責都在 scope 內」才會寫入，
   * 檢查與寫入在同一個交易裡，兩位副總經理同時指派也不會互蓋。回傳 true＝已寫入。
   * audit：auditIfChangedStmt，同一個交易，只在寫入成功時才會留下。
   */
  async setAssign(client, email, role, by, { scope = null, audit = null } = {}) {
    const au = audit ? [audit] : [];
    if (!role) {
      const [r] = await this.d1.batch([this.d1.prepare('DELETE FROM client_assign WHERE client = ? AND user_email = ?').bind(client, email), ...au]);
      return !!r.meta?.changes;
    }
    const sc = scope ? JSON.stringify(scope) : null;
    // 擋下：要設主責，但現任主責是 scope 以外的人
    const blocked = `?4 = 'lead' AND ?5 IS NOT NULL AND EXISTS (SELECT 1 FROM client_assign WHERE client = ?1 AND role = 'lead' AND user_email <> ?2 AND user_email NOT IN (SELECT value FROM json_each(?5)))`;
    const stmts = [
      this.d1
        .prepare(
          `INSERT INTO client_assign (client, user_email, role, assigned_by, assigned_at) SELECT ?1, ?2, ?4, ?3, ?6 WHERE NOT (${blocked})
           ON CONFLICT(client, user_email) DO UPDATE SET role = excluded.role, assigned_by = excluded.assigned_by, assigned_at = excluded.assigned_at`
        )
        .bind(client, email, by, role, sc, now()),
      // 紀錄緊接在寫入之後，被擋下（沒改到資料）就不記
      ...au,
    ];
    if (role === 'lead')
      stmts.push(
        this.d1
          .prepare(
            `UPDATE client_assign SET role = 'support' WHERE client = ?1 AND role = 'lead' AND user_email <> ?2
               AND (?3 IS NULL OR user_email IN (SELECT value FROM json_each(?3)))
               AND EXISTS (SELECT 1 FROM client_assign WHERE client = ?1 AND user_email = ?2 AND role = 'lead')`
          )
          .bind(client, email, sc)
      );
    const res = await this.d1.batch(stmts);
    return !!res[0].meta?.changes;
  }
  /** 客戶×業務總表的附帶數字：每家客戶的提案數、近 90 天競媒廣編數；每位業務近 30 天看客戶次數 */
  async assignStats() {
    const since90 = new Date(Date.now() - 90 * 86400e3).toISOString().slice(0, 10);
    const since30 = new Date(Date.now() - 30 * 86400e3).toISOString();
    const [props, ads, views] = await Promise.all([
      this.d1.prepare("SELECT client, owner, COUNT(*) AS n, SUM(CASE WHEN status IN ('idea','researching','pitched') THEN 1 ELSE 0 END) AS open FROM proposals WHERE client IS NOT NULL GROUP BY client, owner").all(),
      this.d1.prepare("SELECT advertiser AS client, COUNT(*) AS n, MAX(COALESCE(date, month)) AS last FROM ledger WHERE advertiser <> '' AND substr(COALESCE(date, month || '-01'), 1, 10) >= ? GROUP BY advertiser").bind(since90).all(),
      this.d1.prepare("SELECT user_email, target AS client, COUNT(*) AS n, MAX(at) AS last FROM audit WHERE action = 'view.client' AND at >= ? GROUP BY user_email, target").bind(since30).all(),
    ]);
    return { proposals: props.results, ads: ads.results, views: views.results };
  }
  /** 客戶相關文章（廣編帳本＋提及），客戶研究室用 */
  async clientArticles(name, aliases = [], limit = 60) {
    const { results } = await this.d1
      .prepare(
        `SELECT a.* FROM articles a WHERE EXISTS (SELECT 1 FROM json_each(a.clients) j WHERE j.value = ?)
           OR a.id IN (SELECT article_id FROM ledger WHERE advertiser IN (SELECT value FROM json_each(?)))
         ORDER BY COALESCE(a.date, a.first_seen) DESC LIMIT ?`
      )
      .bind(name, JSON.stringify([name, ...aliases]), limit)
      .all();
    return results.map((r) => this.rowToItem(r));
  }

  // ---------- 提案機會 ----------
  /** owners：看得到誰的提案（null＝全部；陣列＝這些人的） */
  async proposals({ client = null, owners = null } = {}) {
    const where = [];
    const args = [];
    if (owners) where.push('owner IN (SELECT value FROM json_each(?))'), args.push(JSON.stringify(owners));
    if (client) where.push('client = ?'), args.push(client);
    const { results } = await this.d1
      .prepare(
        `SELECT * FROM proposals ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
         ORDER BY CASE status WHEN 'won' THEN 3 WHEN 'lost' THEN 4 WHEN 'dropped' THEN 5 ELSE 1 END, updated_at DESC LIMIT 500`
      )
      .bind(...args)
      .all();
    return results.map((r) => ({ ...r, sources: J(r.sources, []) }));
  }
  async proposal(id) {
    const r = await this.d1.prepare('SELECT * FROM proposals WHERE id = ?').bind(id).first();
    return r ? { ...r, sources: J(r.sources, []) } : null;
  }
  /**
   * version：修改時帶讀到的 updated_at，與資料庫不符就不寫（回 false）。新增時為 null。
   * audit：auditIfChangedStmt，同一個交易，有寫入才記。
   */
  async putProposal(p, by, { version = null, audit = null } = {}) {
    const t = now();
    if (version) {
      const [r] = await this.d1.batch([
        this.d1
          .prepare(
            `UPDATE proposals SET title = ?, client = ?, industry = ?, angle = ?, next_step = ?, status = ?, due = ?, visibility = ?, sources = ?, updated_at = ?, updated_by = ?
             WHERE id = ? AND updated_at = ?`
          )
          .bind(p.title, p.client, p.industry, p.angle, p.next_step, p.status, p.due, p.visibility, JSON.stringify(p.sources || []), t, by, p.id, version),
        ...(audit ? [audit] : []),
      ]);
      return !!r.meta?.changes;
    }
    const ins = this.d1
      .prepare(
        `INSERT INTO proposals (id, title, client, industry, angle, next_step, status, due, owner, visibility, sources, created_at, updated_at, updated_by)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET title = excluded.title, client = excluded.client, industry = excluded.industry, angle = excluded.angle,
           next_step = excluded.next_step, status = excluded.status, due = excluded.due, visibility = excluded.visibility,
           sources = excluded.sources, updated_at = excluded.updated_at, updated_by = excluded.updated_by`
      )
      .bind(p.id, p.title, p.client, p.industry, p.angle, p.next_step, p.status, p.due, p.owner, p.visibility, JSON.stringify(p.sources || []), t, t, by);
    await this.d1.batch([ins, ...(audit ? [audit] : [])]);
    return true;
  }
  /** 只改狀態（拖放用）。version＝讀到的 updated_at，不一致表示別人改過，回 false */
  async setProposalStatus(id, status, version, by, audit = null) {
    const [r] = await this.d1.batch([
      this.d1.prepare('UPDATE proposals SET status = ?, updated_at = ?, updated_by = ? WHERE id = ? AND updated_at = ?').bind(status, now(), by, id, version),
      ...(audit ? [audit] : []),
    ]);
    return !!r.meta?.changes;
  }
  async assigneesOf(client) {
    const { results } = await this.d1.prepare('SELECT user_email, role FROM client_assign WHERE client = ?').bind(client).all();
    return results;
  }
  async deleteProposal(id) {
    await this.d1.prepare('DELETE FROM proposals WHERE id = ?').bind(id).run();
  }

  // ---------- 客戶筆記（只有本人） ----------
  /** owners：看得到誰的筆記（null＝全部） */
  async notes(client, owners = null) {
    const where = ['client = ?'];
    const args = [client];
    if (owners) where.push('owner IN (SELECT value FROM json_each(?))'), args.push(JSON.stringify(owners));
    const { results } = await this.d1.prepare(`SELECT * FROM notes WHERE ${where.join(' AND ')} ORDER BY updated_at DESC LIMIT 300`).bind(...args).all();
    return results;
  }
  async noteCounts(owners = null) {
    const q = owners
      ? this.d1.prepare('SELECT client, COUNT(*) AS n FROM notes WHERE owner IN (SELECT value FROM json_each(?)) GROUP BY client').bind(JSON.stringify(owners))
      : this.d1.prepare('SELECT client, COUNT(*) AS n FROM notes GROUP BY client');
    const { results } = await q.all();
    return Object.fromEntries(results.map((r) => [r.client, r.n]));
  }
  async putNote({ id, client, body }, owner) {
    const t = now();
    if (id) {
      const r = await this.d1.prepare('UPDATE notes SET body = ?, updated_at = ? WHERE id = ? AND owner = ?').bind(body, t, id, owner).run();
      return r.meta?.changes ? id : null;
    }
    const nid = newId();
    await this.d1.prepare('INSERT INTO notes (id, client, owner, body, created_at, updated_at) VALUES (?,?,?,?,?,?)').bind(nid, client, owner, body, t, t).run();
    return nid;
  }
  async deleteNote(id, owner) {
    const r = await this.d1.prepare('DELETE FROM notes WHERE id = ? AND owner = ?').bind(id, owner).run();
    return r.meta?.changes || 0;
  }


}

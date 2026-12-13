// D1 存取層。所有 SQL 都用參數綁定，不拼字串。
import SIGNALS from '../config/signals.json' with { type: 'json' };
import CLIENTS from '../config/clients.json' with { type: 'json' };
import AUTHORS from '../config/authors.json' with { type: 'json' };

const now = () => new Date().toISOString();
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
    return {
      signals: SIGNALS,
      clients,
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
           verdict, score, reasons, industries, clients, pending_author, kept, first_seen, fetched_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET title=excluded.title, author=excluded.author, author_url=excluded.author_url,
           date=COALESCE(excluded.date, articles.date), summary=excluded.summary, badge=excluded.badge, zone=excluded.zone,
           body_marks=excluded.body_marks, verdict=excluded.verdict, score=excluded.score, reasons=excluded.reasons,
           industries=excluded.industries, clients=excluded.clients, pending_author=excluded.pending_author,
           kept=excluded.kept, fetched_at=excluded.fetched_at`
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
        now()
      );
  }
  /** 帳本：先刪這篇的舊對應再寫新的，判定改變（例如降為一般報導）時自動移出 */
  ledgerStmts(a) {
    if (!Array.isArray(a.advertisers)) return [];
    const id = a.id;
    const month = String(a.date || a.firstSeen || now()).slice(0, 7);
    return [
      this.d1.prepare('DELETE FROM ledger WHERE article_id = ?').bind(id),
      ...a.advertisers.map((x) =>
        this.d1
          .prepare('INSERT OR REPLACE INTO ledger (article_id, advertiser, is_client, industry, source, verdict, month, date, title, url) VALUES (?,?,?,?,?,?,?,?,?,?)')
          .bind(id, x.advertiser, x.isClient ? 1 : 0, x.industry, a.source, a.verdict, month, a.date || null, (a.title || '').slice(0, 200), a.url)
      ),
    ];
  }
  async upsertMany(rows) {
    if (!rows.length) return;
    const stmts = rows.flatMap((r) => [this.upsertStmt(r), ...this.ledgerStmts(r)]);
    for (let i = 0; i < stmts.length; i += 100) await this.d1.batch(stmts.slice(i, i + 100));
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
    };
  }

  async hits({ days = 30, limit = 2000 } = {}) {
    const since = new Date(Date.now() - days * 86400e3).toISOString();
    const { results } = await this.d1
      .prepare('SELECT * FROM articles WHERE kept = 1 AND (date IS NULL OR date >= ?) ORDER BY date DESC LIMIT ?')
      .bind(since, limit)
      .all();
    return results.map((r) => this.rowToItem(r));
  }

  async newSince(iso) {
    const { results } = await this.d1
      .prepare("SELECT * FROM articles WHERE kept = 1 AND verdict != 'editorial' AND first_seen >= ? ORDER BY score DESC LIMIT 200")
      .bind(iso)
      .all();
    return results.map((r) => this.rowToItem(r));
  }

  async pendingAuthors({ days = 30, limit = 200 } = {}) {
    const since = new Date(Date.now() - days * 86400e3).toISOString();
    const { results } = await this.d1
      .prepare(
        `SELECT a.pending_author AS name, a.source AS source, COUNT(*) AS n, MAX(a.title) AS sample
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

  async prune(retentionDays) {
    const cut = new Date(Date.now() - retentionDays * 86400e3).toISOString();
    const r = await this.d1
      .prepare('DELETE FROM articles WHERE first_seen < ? AND (date IS NULL OR date < ?) AND id NOT IN (SELECT id FROM saved)')
      .bind(cut, cut)
      .run();
    await this.d1.prepare('DELETE FROM runs WHERE at < ?').bind(cut).run();
    return r.meta?.changes || 0;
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

  async saved() {
    const { results } = await this.d1.prepare('SELECT * FROM saved ORDER BY saved_at DESC').all();
    return results.map((r) => ({ ...J(r.snapshot, {}), id: r.id, savedAt: r.saved_at }));
  }
  async save(id, remove) {
    if (remove) return this.d1.prepare('DELETE FROM saved WHERE id = ?').bind(id).run();
    const row = await this.d1.prepare('SELECT * FROM articles WHERE id = ?').bind(id).first();
    if (!row) return null;
    return this.d1
      .prepare('INSERT INTO saved (id, saved_at, snapshot) VALUES (?,?,?) ON CONFLICT(id) DO NOTHING')
      .bind(id, now(), JSON.stringify(this.rowToItem(row)))
      .run();
  }
}

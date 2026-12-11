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
  async upsertMany(rows) {
    if (rows.length) await this.d1.batch(rows.map((r) => this.upsertStmt(r)));
  }

  rowToItem(r) {
    return {
      id: r.id,
      source: r.source,
      url: r.url,
      title: r.title,
      author: r.author,
      authorUrl: r.author_url,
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

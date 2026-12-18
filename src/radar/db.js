// 產業雷達的 D1 存取。所有 SQL 參數綁定。
const J = (s, d) => {
  try {
    return s == null ? d : JSON.parse(s);
  } catch {
    return d;
  }
};
const now = () => new Date().toISOString();

export class RadarDB {
  constructor(d1) {
    this.d1 = d1;
  }

  async existingIds(ids) {
    const found = new Set();
    for (let i = 0; i < ids.length; i += 90) {
      const part = ids.slice(i, i + 90);
      const { results } = await this.d1.prepare(`SELECT id FROM radar_items WHERE id IN (${part.map(() => '?').join(',')})`).bind(...part).all();
      for (const r of results) found.add(r.id);
    }
    return found;
  }

  async upsert(items) {
    if (!items.length) return;
    const t = now();
    await this.d1.batch(
      items.map((a) =>
        this.d1
          .prepare(
            `INSERT INTO radar_items (id, source_id, source_name, source_kind, url, title, date, event_date, industry, type, verdict, importance,
               topic, clients, facts, evidence, inference, angle, questions, excerpt, ai_status, ai_model, first_seen, updated_at)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
             ON CONFLICT(id) DO UPDATE SET title=excluded.title, date=COALESCE(excluded.date, radar_items.date), event_date=excluded.event_date,
               industry=excluded.industry, type=excluded.type, verdict=excluded.verdict, importance=excluded.importance, topic=excluded.topic,
               clients=excluded.clients, facts=excluded.facts, evidence=excluded.evidence, inference=excluded.inference, angle=excluded.angle,
               questions=excluded.questions, excerpt=excluded.excerpt, ai_status=excluded.ai_status, ai_model=excluded.ai_model, updated_at=excluded.updated_at`
          )
          .bind(
            a.id,
            a.source_id,
            a.source_name,
            a.source_kind,
            a.url,
            a.title,
            a.date || null,
            a.event_date || null,
            a.industry || '',
            a.type,
            a.verdict,
            a.importance,
            a.topic || '',
            JSON.stringify(a.clients || []),
            a.facts || '',
            a.evidence || '',
            a.inference || '',
            a.angle || '',
            JSON.stringify(a.questions || []),
            a.excerpt || '',
            a.ai_status,
            a.ai_model || '',
            a.first_seen || t,
            t
          )
      )
    );
  }

  /** 篩選查詢：days、industry、client、importance、type、q（標題、Topic、事實、客戶） */
  async list({ days = 30, industry, client, clientsAny = [], importance, type, source, q, limit = 200, offset = 0 } = {}) {
    const since = new Date(Date.now() + 8 * 3600e3 - days * 86400e3).toISOString().slice(0, 10);
    const where = ['COALESCE(date, substr(first_seen, 1, 10)) >= ?'];
    const args = [since];
    const add = (cond, ...vals) => {
      where.push(cond);
      args.push(...vals);
    };
    if (industry) add('industry = ?', industry);
    if (importance) add('importance = ?', importance);
    if (type) add('type = ?', type);
    if (source) add('source_id = ?', source);
    if (client === '__any') add("clients <> '[]'");
    else if (client) add('clients LIKE ?', `%${JSON.stringify(client)}%`);
    if (clientsAny.length) add(`(${clientsAny.map(() => 'clients LIKE ?').join(' OR ')})`, ...clientsAny.map((c) => `%${JSON.stringify(c)}%`));
    if (q) {
      for (const w of q.split(/\s+/).filter(Boolean).slice(0, 5)) {
        const p = `%${w.replace(/[%_]/g, '')}%`;
        add('(title LIKE ? OR topic LIKE ? OR facts LIKE ? OR clients LIKE ? OR source_name LIKE ?)', p, p, p, p, p);
      }
    }
    const sql = `SELECT id, source_id, source_name, source_kind, url, title, date, event_date, industry, type, verdict, importance, topic, clients,
        facts, evidence, inference, angle, questions, ai_status, first_seen
      FROM radar_items WHERE ${where.join(' AND ')}
      ORDER BY COALESCE(date, substr(first_seen, 1, 10)) DESC, CASE importance WHEN '高' THEN 0 ELSE 1 END, first_seen DESC
      LIMIT ? OFFSET ?`;
    const { results } = await this.d1.prepare(sql).bind(...args, limit, offset).all();
    const total = await this.d1.prepare(`SELECT COUNT(*) AS n FROM radar_items WHERE ${where.join(' AND ')}`).bind(...args).first();
    return { total: total?.n || 0, items: results.map(row) };
  }

  async get(id) {
    const r = await this.d1.prepare('SELECT * FROM radar_items WHERE id = ?').bind(id).first();
    if (!r) return null;
    delete r.excerpt;
    return row(r);
  }

  /** 各產業近 days 天則數、高重要性則數與最新日期 */
  async coverage(days = 7) {
    const since = new Date(Date.now() + 8 * 3600e3 - days * 86400e3).toISOString().slice(0, 10);
    const { results } = await this.d1
      .prepare(
        `SELECT industry, COUNT(*) AS n, SUM(importance = '高') AS high, MAX(date) AS latest
         FROM radar_items WHERE COALESCE(date, substr(first_seen, 1, 10)) >= ? GROUP BY industry`
      )
      .bind(since)
      .all();
    return results;
  }

  /** 總覽：近 days 天每日則數、高重要性則數、客戶相關則數與各客戶則數、各類型則數 */
  async overview(days = 14, weekDays = 7) {
    const since = new Date(Date.now() + 8 * 3600e3 - days * 86400e3).toISOString().slice(0, 10);
    const week = new Date(Date.now() + 8 * 3600e3 - weekDays * 86400e3).toISOString().slice(0, 10);
    const { results } = await this.d1
      .prepare("SELECT COALESCE(date, substr(first_seen, 1, 10)) AS d, importance, clients, type FROM radar_items WHERE COALESCE(date, substr(first_seen, 1, 10)) >= ? LIMIT 5000")
      .bind(since)
      .all();
    const daily = {};
    const byClient = {};
    const byType = {};
    let total = 0;
    let high = 0;
    let withClient = 0;
    for (const r of results) {
      daily[r.d] = (daily[r.d] || 0) + 1;
      if (r.d < week) continue;
      total += 1;
      if (r.importance === '高') high += 1;
      const cs = J(r.clients, []);
      if (cs.length) withClient += 1;
      for (const c of cs) byClient[c] = (byClient[c] || 0) + 1;
      byType[r.type] = (byType[r.type] || 0) + 1;
    }
    const series = [];
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(Date.now() + 8 * 3600e3 - i * 86400e3).toISOString().slice(0, 10);
      series.push({ date: d, n: daily[d] || 0 });
    }
    return { total, high, withClient, daily: series, byClient, byType };
  }

  async sourceStats() {
    const { results } = await this.d1
      .prepare('SELECT source_id, COUNT(*) AS n, MAX(date) AS latest, MAX(first_seen) AS last_seen FROM radar_items GROUP BY source_id')
      .all();
    return results;
  }

  async pendingAi(limit) {
    const { results } = await this.d1.prepare("SELECT * FROM radar_items WHERE ai_status = 'pending' ORDER BY first_seen DESC LIMIT ?").bind(limit).all();
    return results.map(row);
  }

  async purge(retentionDays) {
    const cut = new Date(Date.now() - retentionDays * 86400e3).toISOString();
    const r = await this.d1.prepare('DELETE FROM radar_items WHERE first_seen < ?').bind(cut).run();
    return r.meta?.changes || 0;
  }
}

function row(r) {
  return { ...r, clients: J(r.clients, []), questions: J(r.questions, []) };
}

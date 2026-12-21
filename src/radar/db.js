// 產業雷達的 D1 存取。所有 SQL 參數綁定。
const J = (s, d) => {
  try {
    return s == null ? d : JSON.parse(s);
  } catch {
    return d;
  }
};
const now = () => new Date().toISOString();
// LIKE 參數：跳脫 \ % _ 後前後加 %，搭配 ESCAPE '\\'
export const like = (s) => `%${String(s).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export class RadarDB {
  constructor(d1) {
    this.d1 = d1;
  }

  /** id → { fetch_status, fetch_tries }；去重與重試判斷用 */
  async fetchState(ids) {
    const found = new Map();
    for (let i = 0; i < ids.length; i += 90) {
      const part = ids.slice(i, i + 90);
      if (!part.length) continue;
      const { results } = await this.d1
        .prepare(`SELECT id, fetch_status, fetch_tries, ai_tries FROM radar_items WHERE id IN (${part.map(() => '?').join(',')})`)
        .bind(...part)
        .all();
      for (const r of results) found.set(r.id, r);
    }
    return found;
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
               topic, clients, facts, evidence, inference, angle, questions, excerpt, ai_status, ai_model, first_seen, updated_at,
               fetch_status, fetch_tries, ai_tries, note)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
             ON CONFLICT(id) DO UPDATE SET title=excluded.title, date=COALESCE(excluded.date, radar_items.date), event_date=excluded.event_date,
               industry=excluded.industry, type=excluded.type, verdict=excluded.verdict, importance=excluded.importance, topic=excluded.topic,
               clients=excluded.clients, facts=excluded.facts, evidence=excluded.evidence, inference=excluded.inference, angle=excluded.angle,
               questions=excluded.questions, excerpt=excluded.excerpt, ai_status=excluded.ai_status, ai_model=excluded.ai_model, updated_at=excluded.updated_at,
               fetch_status=excluded.fetch_status, fetch_tries=excluded.fetch_tries, ai_tries=MAX(radar_items.ai_tries, excluded.ai_tries), note=excluded.note`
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
            t,
            a.fetch_status || 'ok',
            a.fetch_tries || 0,
            a.ai_tries || 0,
            a.note || ''
          )
      )
    );
  }

  /** 篩選查詢：days、industry、client、importance、type、q（標題、Topic、事實、客戶） */
  async list({ days = 30, from = null, to = null, industry, client, clientsAny = [], importance, type, source, q, limit = 200, offset = 0 } = {}) {
    const since = from || new Date(Date.now() + 8 * 3600e3 - days * 86400e3).toISOString().slice(0, 10);
    const where = ["fetch_status NOT IN ('skip', 'recheck')", 'COALESCE(date, substr(first_seen, 1, 10)) >= ?'];
    const args = [since];
    if (to) {
      where.push('COALESCE(date, substr(first_seen, 1, 10)) <= ?');
      args.push(to);
    }
    const add = (cond, ...vals) => {
      where.push(cond);
      args.push(...vals);
    };
    if (industry) add('industry = ?', industry);
    if (importance) add('importance = ?', importance);
    if (type) add('type = ?', type);
    if (source) add('source_id = ?', source);
    if (client === '__any') add("clients <> '[]'");
    else if (client) add("clients LIKE ? ESCAPE '\\'", like(JSON.stringify(client)));
    if (clientsAny.length) add(`(${clientsAny.map(() => "clients LIKE ? ESCAPE '\\'").join(' OR ')})`, ...clientsAny.map((c) => like(JSON.stringify(c))));
    if (q) {
      for (const w of q.split(/\s+/).filter(Boolean).slice(0, 5)) {
        const p = like(w);
        add("(title LIKE ? ESCAPE '\\' OR topic LIKE ? ESCAPE '\\' OR facts LIKE ? ESCAPE '\\' OR clients LIKE ? ESCAPE '\\' OR source_name LIKE ? ESCAPE '\\')", p, p, p, p, p);
      }
    }
    const sql = `SELECT id, source_id, source_name, source_kind, url, title, date, event_date, industry, type, verdict, importance, topic, clients,
        facts, evidence, inference, angle, questions, ai_status, fetch_status, first_seen
      FROM radar_items WHERE ${where.join(' AND ')}
      ORDER BY COALESCE(date, substr(first_seen, 1, 10)) DESC, CASE importance WHEN '高' THEN 0 ELSE 1 END, first_seen DESC, id
      LIMIT ? OFFSET ?`;
    const { results } = await this.d1.prepare(sql).bind(...args, limit, offset).all();
    const total = await this.d1.prepare(`SELECT COUNT(*) AS n FROM radar_items WHERE ${where.join(' AND ')}`).bind(...args).first();
    return { total: total?.n || 0, items: results.map(row) };
  }

  async get(id) {
    const r = await this.d1.prepare("SELECT * FROM radar_items WHERE id = ? AND fetch_status NOT IN ('skip', 'recheck')").bind(id).first();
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
         FROM radar_items WHERE fetch_status NOT IN ('skip', 'recheck') AND COALESCE(date, substr(first_seen, 1, 10)) >= ? GROUP BY industry`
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
      .prepare("SELECT COALESCE(date, substr(first_seen, 1, 10)) AS d, importance, clients, type FROM radar_items WHERE fetch_status NOT IN ('skip', 'recheck') AND COALESCE(date, substr(first_seen, 1, 10)) >= ? LIMIT 5000")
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
      .prepare("SELECT source_id, COUNT(*) AS n, MAX(date) AS latest, MAX(first_seen) AS last_seen FROM radar_items WHERE fetch_status NOT IN ('skip', 'recheck') GROUP BY source_id")
      .all();
    return results;
  }

  /** 需要補摘要的：未完成、還留原文節錄、試不到 maxTries 次、在收錄期內；有客戶或重要性高的先做 */
  async needsAi(limit, maxTries, windowDays) {
    const since = new Date(Date.now() - windowDays * 86400e3).toISOString();
    const { results } = await this.d1
      .prepare(
        `SELECT * FROM radar_items WHERE ai_status <> 'done' AND fetch_status = 'ok' AND length(excerpt) >= 40 AND ai_tries < ? AND first_seen >= ?
         ORDER BY CASE WHEN clients <> '[]' OR importance = '高' THEN 0 ELSE 1 END, first_seen DESC LIMIT ?`
      )
      .bind(maxTries, since, limit)
      .all();
    return results.map(row);
  }

  async bumpAiTries(id) {
    await this.d1.prepare('UPDATE radar_items SET ai_tries = ai_tries + 1, updated_at = ? WHERE id = ?').bind(now(), id).run();
  }

  /** 寫回補摘要結果；完成時清掉原文節錄。次數已在呼叫前由 bumpAiTries 記過 */
  async setAi(id, f) {
    if (f.ai_status !== 'done') {
      await this.d1.prepare("UPDATE radar_items SET ai_status = 'failed', updated_at = ? WHERE id = ?").bind(now(), id).run();
      return;
    }
    await this.d1
      .prepare(
        `UPDATE radar_items SET ai_status = 'done', ai_model = ?, topic = ?, facts = ?, evidence = ?, inference = ?, angle = ?, questions = ?,
           event_date = ?, excerpt = '', updated_at = ? WHERE id = ?`
      )
      .bind(f.ai_model, f.topic || '', f.facts || '', f.evidence || '', f.inference || '', f.angle || '', JSON.stringify(f.questions || []), f.event_date || null, now(), id)
      .run();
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

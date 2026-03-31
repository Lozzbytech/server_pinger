const { getDb, persist } = require('../config/database');
const logger = require('../utils/logger');

function rowToObj(row, columns) {
  const obj = {};
  columns.forEach((col, i) => { obj[col] = row[i]; });
  return obj;
}

function queryAll(sql, params = []) {
  const db = getDb();
  const stmt = db.prepare(sql);
  if (params.length) stmt.bind(params);
  const results = [];
  const columns = stmt.getColumnNames();
  while (stmt.step()) {
    results.push(rowToObj(stmt.get(), columns));
  }
  stmt.free();
  return results;
}

function queryOne(sql, params = []) {
  const rows = queryAll(sql, params);
  return rows.length > 0 ? rows[0] : null;
}

function run(sql, params = []) {
  const db = getDb();
  db.run(sql, params);
  persist();
}

// --- CRUD ---

function addUrl(url, intervalSeconds = 300, timeoutMs = 10000) {
  // Validate URL format
  try { new URL(url); } catch { throw new Error(`Invalid URL: ${url}`); }
  if (intervalSeconds < 30 || intervalSeconds > 86400) {
    throw new Error('Interval must be between 30 and 86400 seconds');
  }
  if (timeoutMs < 1000 || timeoutMs > 60000) {
    throw new Error('Timeout must be between 1000 and 60000 ms');
  }

  const existing = queryOne('SELECT id FROM urls WHERE url = ?', [url]);
  if (existing) throw new Error(`URL already monitored: ${url}`);

  run(
    'INSERT INTO urls (url, interval_seconds, timeout_ms) VALUES (?, ?, ?)',
    [url, intervalSeconds, timeoutMs]
  );

  const added = queryOne('SELECT * FROM urls WHERE url = ?', [url]);
  logger.info('URL added', { id: added.id, url });
  return added;
}

function removeUrl(id) {
  const url = getUrl(id);
  if (!url) throw new Error(`URL with id ${id} not found`);
  run('DELETE FROM urls WHERE id = ?', [id]);
  logger.info('URL removed', { id, url: url.url });
  return url;
}

function getUrl(id) {
  return queryOne('SELECT * FROM urls WHERE id = ?', [id]);
}

function getAllUrls(activeOnly = false) {
  if (activeOnly) {
    return queryAll('SELECT * FROM urls WHERE is_active = 1 ORDER BY id');
  }
  return queryAll('SELECT * FROM urls ORDER BY id');
}

function updateUrl(id, updates) {
  const url = getUrl(id);
  if (!url) throw new Error(`URL with id ${id} not found`);

  const allowed = ['url', 'interval_seconds', 'timeout_ms'];
  const sets = [];
  const params = [];

  for (const key of allowed) {
    if (updates[key] !== undefined) {
      sets.push(`${key} = ?`);
      params.push(updates[key]);
    }
  }

  if (sets.length === 0) throw new Error('No valid fields to update');

  params.push(id);
  run(`UPDATE urls SET ${sets.join(', ')} WHERE id = ?`, params);
  logger.info('URL updated', { id, updates });
  return getUrl(id);
}

function toggleActive(id) {
  const url = getUrl(id);
  if (!url) throw new Error(`URL with id ${id} not found`);
  const newState = url.is_active ? 0 : 1;
  run('UPDATE urls SET is_active = ? WHERE id = ?', [newState, id]);
  logger.info('URL toggled', { id, active: !!newState });
  return getUrl(id);
}

function recordPing(urlId, success, statusCode, responseTime, errorMessage) {
  const db = getDb();

  // Insert history
  db.run(
    'INSERT INTO ping_history (url_id, status_code, response_time, success, error_message) VALUES (?, ?, ?, ?, ?)',
    [urlId, statusCode || null, responseTime || null, success ? 1 : 0, errorMessage || null]
  );

  // Update URL stats
  if (success) {
    db.run(`
      UPDATE urls SET
        last_ping_at = datetime('now'),
        last_status = ?,
        last_response_time = ?,
        consecutive_failures = 0,
        total_pings = total_pings + 1,
        successful_pings = successful_pings + 1
      WHERE id = ?
    `, [statusCode, responseTime, urlId]);
  } else {
    db.run(`
      UPDATE urls SET
        last_ping_at = datetime('now'),
        last_status = ?,
        consecutive_failures = consecutive_failures + 1,
        total_pings = total_pings + 1
      WHERE id = ?
    `, [statusCode || null, urlId]);
  }

  persist();
}

function getHistory(urlId, limit = 50, offset = 0) {
  return queryAll(
    'SELECT * FROM ping_history WHERE url_id = ? ORDER BY pinged_at DESC LIMIT ? OFFSET ?',
    [urlId, limit, offset]
  );
}

function getHistoryCount(urlId) {
  const row = queryOne('SELECT COUNT(*) as count FROM ping_history WHERE url_id = ?', [urlId]);
  return row ? row.count : 0;
}

function getStats(urlId) {
  const url = getUrl(urlId);
  if (!url) throw new Error(`URL with id ${urlId} not found`);

  const uptimePercent = url.total_pings > 0
    ? ((url.successful_pings / url.total_pings) * 100).toFixed(2)
    : 0;

  // Avg response time (last 24h, successful pings only)
  const avgRow = queryOne(
    `SELECT AVG(response_time) as avg_time, MIN(response_time) as min_time, MAX(response_time) as max_time
     FROM ping_history
     WHERE url_id = ? AND success = 1 AND pinged_at > datetime('now', '-24 hours')`,
    [urlId]
  );

  return {
    ...url,
    uptimePercent: parseFloat(uptimePercent),
    avgResponseTime: avgRow?.avg_time ? Math.round(avgRow.avg_time) : null,
    minResponseTime: avgRow?.min_time ?? null,
    maxResponseTime: avgRow?.max_time ?? null,
  };
}

function cleanupOldHistory(maxDays = 90) {
  run("DELETE FROM ping_history WHERE pinged_at < datetime('now', '-' || ? || ' days')", [maxDays]);
  logger.info('Old ping history cleaned up', { maxDays });
}

module.exports = {
  addUrl, removeUrl, getUrl, getAllUrls, updateUrl, toggleActive,
  recordPing, getHistory, getHistoryCount, getStats, cleanupOldHistory,
};

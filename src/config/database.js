const initSqlJs = require('sql.js');
const fs = require('fs');
const path = require('path');
const logger = require('../utils/logger');

const DB_PATH = process.env.DATABASE_PATH || path.join(__dirname, '..', '..', 'data', 'pinger.db');

let db = null;

/**
 * Save the in-memory database to disk.
 */
function persist() {
  if (!db) return;
  const dir = path.dirname(DB_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const data = db.export();
  fs.writeFileSync(DB_PATH, Buffer.from(data));
}

/**
 * Initialize the database: load from disk or create new, run migrations.
 */
async function initialize() {
  const SQL = await initSqlJs();

  const dir = path.dirname(DB_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  if (fs.existsSync(DB_PATH)) {
    const fileBuffer = fs.readFileSync(DB_PATH);
    db = new SQL.Database(fileBuffer);
    logger.info('Loaded existing database', { path: DB_PATH });
  } else {
    db = new SQL.Database();
    logger.info('Created new database', { path: DB_PATH });
  }

  // Enable WAL-like behavior (not real WAL in sql.js, but set journal mode)
  db.run('PRAGMA journal_mode = WAL;');
  db.run('PRAGMA foreign_keys = ON;');

  // Create tables
  db.run(`
    CREATE TABLE IF NOT EXISTS urls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      url TEXT NOT NULL UNIQUE,
      interval_seconds INTEGER NOT NULL DEFAULT 300,
      timeout_ms INTEGER NOT NULL DEFAULT 10000,
      is_active INTEGER NOT NULL DEFAULT 1,
      last_ping_at TEXT,
      last_status INTEGER,
      last_response_time INTEGER,
      consecutive_failures INTEGER DEFAULT 0,
      total_pings INTEGER DEFAULT 0,
      successful_pings INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS ping_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      url_id INTEGER NOT NULL,
      pinged_at TEXT DEFAULT (datetime('now')),
      status_code INTEGER,
      response_time INTEGER,
      success INTEGER NOT NULL,
      error_message TEXT,
      FOREIGN KEY (url_id) REFERENCES urls(id) ON DELETE CASCADE
    );
  `);

  // Indexes
  db.run('CREATE INDEX IF NOT EXISTS idx_ping_history_url_id ON ping_history(url_id);');
  db.run('CREATE INDEX IF NOT EXISTS idx_ping_history_pinged_at ON ping_history(pinged_at);');
  db.run('CREATE INDEX IF NOT EXISTS idx_urls_is_active ON urls(is_active);');

  persist();
  logger.info('Database schema initialized');
}

/**
 * Get the database instance. Throws if not initialized.
 */
function getDb() {
  if (!db) throw new Error('Database not initialized. Call initialize() first.');
  return db;
}

/**
 * Close the database and persist final state.
 */
function close() {
  if (db) {
    persist();
    db.close();
    db = null;
    logger.info('Database closed');
  }
}

// Auto-persist every 30 seconds to avoid data loss
let persistInterval = null;
function startAutoPersist(intervalMs = 30000) {
  if (persistInterval) return;
  persistInterval = setInterval(() => {
    try { persist(); } catch (e) { logger.error('Auto-persist failed', { error: e.message }); }
  }, intervalMs);
}
function stopAutoPersist() {
  if (persistInterval) { clearInterval(persistInterval); persistInterval = null; }
}

module.exports = { initialize, getDb, persist, close, startAutoPersist, stopAutoPersist };

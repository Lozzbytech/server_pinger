const axios = require('axios');
const { performance } = require('perf_hooks');
const urlService = require('./url.service');
const logger = require('../utils/logger');

// Map<urlId, intervalHandle>
const timers = new Map();

/**
 * Execute a single ping for a URL.
 */
async function executePing(urlId) {
  const urlRecord = urlService.getUrl(urlId);
  if (!urlRecord || !urlRecord.is_active) {
    stopPinging(urlId);
    return;
  }

  const { url, timeout_ms } = urlRecord;
  const start = performance.now();

  try {
    // Try HEAD first (lighter), fall back to GET
    let response;
    try {
      response = await axios.head(url, {
        timeout: timeout_ms,
        maxRedirects: 5,
        validateStatus: () => true, // Accept any status code
        headers: { 'User-Agent': 'ServerPinger/1.0' },
      });
    } catch {
      response = await axios.get(url, {
        timeout: timeout_ms,
        maxRedirects: 5,
        validateStatus: () => true,
        headers: { 'User-Agent': 'ServerPinger/1.0' },
      });
    }

    const responseTime = Math.round(performance.now() - start);
    const statusCode = response.status;
    const success = statusCode >= 200 && statusCode < 400;

    urlService.recordPing(urlId, success, statusCode, responseTime, success ? null : `HTTP ${statusCode}`);
    logger.debug(`Ping ${success ? 'OK' : 'FAIL'}`, { url, statusCode, responseTime: `${responseTime}ms` });

  } catch (err) {
    const responseTime = Math.round(performance.now() - start);
    let errorMsg = err.message;

    if (err.code === 'ECONNREFUSED') errorMsg = 'Connection refused';
    else if (err.code === 'ENOTFOUND') errorMsg = 'DNS resolution failed';
    else if (err.code === 'ETIMEDOUT' || err.code === 'ECONNABORTED') errorMsg = 'Request timed out';
    else if (err.code === 'ERR_TLS_CERT_ALTNAME_INVALID' || err.code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE') errorMsg = 'SSL certificate error';

    urlService.recordPing(urlId, false, null, responseTime, errorMsg);
    logger.warn(`Ping FAIL`, { url, error: errorMsg, responseTime: `${responseTime}ms` });

    const updated = urlService.getUrl(urlId);
    if (updated && updated.consecutive_failures === 3) {
      logger.error(`URL down (3 consecutive failures)`, { url, id: urlId });
    }
  }
}

/**
 * Start periodic pinging for a URL.
 */
function startPinging(urlId) {
  const urlRecord = urlService.getUrl(urlId);
  if (!urlRecord) {
    logger.warn('Cannot start pinging: URL not found', { id: urlId });
    return;
  }

  // Clear existing timer if any
  stopPinging(urlId);

  const intervalMs = urlRecord.interval_seconds * 1000;
  logger.info('Starting pinger', { id: urlId, url: urlRecord.url, intervalSec: urlRecord.interval_seconds });

  // Ping immediately, then on interval
  executePing(urlId);
  const handle = setInterval(() => executePing(urlId), intervalMs);
  timers.set(urlId, handle);
}

/**
 * Stop pinging a URL.
 */
function stopPinging(urlId) {
  if (timers.has(urlId)) {
    clearInterval(timers.get(urlId));
    timers.delete(urlId);
    logger.info('Stopped pinger', { id: urlId });
  }
}

/**
 * Restart pinger for a URL (e.g. after config change).
 */
function restartPinging(urlId) {
  stopPinging(urlId);
  const urlRecord = urlService.getUrl(urlId);
  if (urlRecord && urlRecord.is_active) {
    startPinging(urlId);
  }
}

/**
 * Initialize all active URL pingers on startup.
 */
function initializeAll() {
  const activeUrls = urlService.getAllUrls(true);
  logger.info(`Initializing pingers for ${activeUrls.length} active URL(s)`);
  for (const url of activeUrls) {
    startPinging(url.id);
  }
}

/**
 * Stop all pingers gracefully.
 */
function shutdownAll() {
  logger.info(`Shutting down ${timers.size} active pinger(s)`);
  for (const [urlId, handle] of timers) {
    clearInterval(handle);
  }
  timers.clear();
}

/**
 * Get count of active timers.
 */
function getActiveCount() {
  return timers.size;
}

module.exports = {
  executePing, startPinging, stopPinging, restartPinging,
  initializeAll, shutdownAll, getActiveCount,
};

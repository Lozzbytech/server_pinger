const express = require('express');
const axios = require('axios');
const urlService = require('../services/url.service');
const pingerService = require('../services/pinger.service');
const logger = require('../utils/logger');

const router = express.Router();

// --- List all URLs ---
router.get('/urls', (req, res) => {
  try {
    const urls = urlService.getAllUrls();
    const data = urls.map(u => ({
      ...u,
      isActive: !!u.is_active,
      uptimePercent: u.total_pings > 0
        ? parseFloat(((u.successful_pings / u.total_pings) * 100).toFixed(2))
        : 100,
    }));
    res.json({ success: true, data });
  } catch (err) {
    logger.error('GET /api/urls failed', { error: err.message });
    res.status(500).json({ success: false, error: { message: err.message } });
  }
});

// --- Add URL ---
router.post('/urls', (req, res) => {
  try {
    const { url, intervalSeconds = 300, timeoutMs = 10000 } = req.body;
    if (!url) return res.status(400).json({ success: false, error: { message: 'URL is required' } });

    const added = urlService.addUrl(url, intervalSeconds, timeoutMs);
    pingerService.startPinging(added.id);
    res.status(201).json({ success: true, data: added });
  } catch (err) {
    const status = err.message.includes('already monitored') || err.message.includes('Invalid') ? 400 : 500;
    logger.error('POST /api/urls failed', { error: err.message });
    res.status(status).json({ success: false, error: { message: err.message } });
  }
});

// --- Get single URL ---
router.get('/urls/:id', (req, res) => {
  try {
    const stats = urlService.getStats(parseInt(req.params.id));
    res.json({ success: true, data: stats });
  } catch (err) {
    const status = err.message.includes('not found') ? 404 : 500;
    res.status(status).json({ success: false, error: { message: err.message } });
  }
});

// --- Update URL ---
router.put('/urls/:id', (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const { url, intervalSeconds, timeoutMs } = req.body;
    const updates = {};
    if (url !== undefined) updates.url = url;
    if (intervalSeconds !== undefined) updates.interval_seconds = intervalSeconds;
    if (timeoutMs !== undefined) updates.timeout_ms = timeoutMs;

    const updated = urlService.updateUrl(id, updates);
    pingerService.restartPinging(id);
    res.json({ success: true, data: updated });
  } catch (err) {
    const status = err.message.includes('not found') ? 404 : 400;
    res.status(status).json({ success: false, error: { message: err.message } });
  }
});

// --- Delete URL ---
router.delete('/urls/:id', (req, res) => {
  try {
    const id = parseInt(req.params.id);
    pingerService.stopPinging(id);
    const removed = urlService.removeUrl(id);
    res.json({ success: true, data: removed });
  } catch (err) {
    const status = err.message.includes('not found') ? 404 : 500;
    res.status(status).json({ success: false, error: { message: err.message } });
  }
});

// --- Toggle active ---
router.patch('/urls/:id/toggle', (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const toggled = urlService.toggleActive(id);
    if (toggled.is_active) {
      pingerService.startPinging(id);
    } else {
      pingerService.stopPinging(id);
    }
    res.json({ success: true, data: toggled });
  } catch (err) {
    const status = err.message.includes('not found') ? 404 : 500;
    res.status(status).json({ success: false, error: { message: err.message } });
  }
});

// --- Get ping history ---
router.get('/urls/:id/history', (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const limit = Math.min(parseInt(req.query.limit) || 50, 500);
    const offset = parseInt(req.query.offset) || 0;

    const url = urlService.getUrl(id);
    if (!url) return res.status(404).json({ success: false, error: { message: 'URL not found' } });

    const history = urlService.getHistory(id, limit, offset);
    const total = urlService.getHistoryCount(id);
    res.json({ success: true, data: history, pagination: { total, limit, offset } });
  } catch (err) {
    res.status(500).json({ success: false, error: { message: err.message } });
  }
});

// --- Health check ---
router.get('/health', (req, res) => {
  res.json({
    success: true,
    uptime: process.uptime(),
    activePingers: pingerService.getActiveCount(),
  });
});

// --- Proxy for live preview (only proxies monitored URLs) ---
// Handles both main HTML and sub-resources
router.get(/^\/proxy\/(\d+)(?:\/(.*))?$/, async (req, res) => {
  try {
    const id = parseInt(req.params[0]);
    const subPath = req.params[1] || '';
    
    const urlRecord = urlService.getUrl(id);
    if (!urlRecord) return res.status(404).send('URL not found');

    const targetUrl = new URL(urlRecord.url);
    const fetchUrl = subPath ? `${targetUrl.origin}/${subPath}` : urlRecord.url;

    const upstream = await axios.get(fetchUrl, {
      timeout: 15000,
      responseType: 'arraybuffer',
      maxRedirects: 5,
      headers: { 'User-Agent': 'ServerPinger/1.0 Preview' },
      validateStatus: () => true,
    });

    const contentType = upstream.headers['content-type'] || '';
    if (contentType) res.set('Content-Type', contentType);

    res.removeHeader('x-frame-options');
    res.removeHeader('content-security-policy');
    res.set('X-Frame-Options', 'ALLOWALL');
    res.set('Access-Control-Allow-Origin', '*');

    let body = Buffer.from(upstream.data);

    // If HTML (main page), rewrite asset URLs to go through our proxy
    if (contentType.includes('text/html') && !subPath) {
      let html = body.toString('utf-8');

      // Rewrite relative URLs: src="/..." -> src="/api/proxy/ID/..."
      html = html.replace(/(src|href)=(["'])\//g, `$1=$2/api/proxy/${id}/`);

      // Rewrite absolute URLs to same origin
      const escapedOrigin = targetUrl.origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const originRegex = new RegExp(`(src|href)=(["'])${escapedOrigin}/`, 'g');
      html = html.replace(originRegex, `$1=$2/api/proxy/${id}/`);

      body = Buffer.from(html, 'utf-8');
    }

    // If CSS, rewrite url() references
    if (contentType.includes('text/css')) {
      let css = body.toString('utf-8');
      css = css.replace(/url\(\s*(["']?)\//g, `url($1/api/proxy/${id}/`);
      body = Buffer.from(css, 'utf-8');
    }

    res.status(upstream.status).send(body);
  } catch (err) {
    const id = req.params[0];
    const subPath = req.params[1];
    logger.warn('Proxy fetch failed', { id, subPath, error: err.message });
    res.status(502).send(`
      <html><body style="display:flex;align-items:center;justify-content:center;height:100vh;margin:0;font-family:sans-serif;color:#64748b;background:#f8fafc;">
        <div style="text-align:center"><p style="font-size:14px;">Preview unavailable</p><p style="font-size:12px;color:#94a3b8;">${err.message}</p></div>
      </body></html>
    `);
  }
});

module.exports = router;

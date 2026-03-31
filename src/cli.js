#!/usr/bin/env node

const { Command } = require('commander');
const database = require('./config/database');
const urlService = require('./services/url.service');

const program = new Command();

program
  .name('server-pinger')
  .description('Manage monitored URLs for Server Pinger')
  .version('1.0.0');

async function withDb(fn) {
  await database.initialize();
  try {
    await fn();
  } finally {
    database.close();
  }
}

// --- add ---
program
  .command('add <url>')
  .description('Add a URL to monitor')
  .option('-i, --interval <seconds>', 'Ping interval in seconds', '300')
  .option('-t, --timeout <ms>', 'Request timeout in ms', '10000')
  .action((url, opts) => {
    withDb(() => {
      const added = urlService.addUrl(url, parseInt(opts.interval), parseInt(opts.timeout));
      console.log(`Added URL #${added.id}: ${added.url}`);
      console.log(`  Interval: ${added.interval_seconds}s | Timeout: ${added.timeout_ms}ms`);
    }).catch(err => { console.error(`Error: ${err.message}`); process.exit(1); });
  });

// --- remove ---
program
  .command('remove <id>')
  .description('Remove a monitored URL by ID')
  .action((id) => {
    withDb(() => {
      const removed = urlService.removeUrl(parseInt(id));
      console.log(`Removed URL #${id}: ${removed.url}`);
    }).catch(err => { console.error(`Error: ${err.message}`); process.exit(1); });
  });

// --- list ---
program
  .command('list')
  .description('List all monitored URLs')
  .option('-a, --active', 'Show only active URLs')
  .action((opts) => {
    withDb(() => {
      const urls = urlService.getAllUrls(!!opts.active);
      if (urls.length === 0) {
        console.log('No URLs being monitored.');
        return;
      }
      const rows = urls.map(u => {
        const uptime = u.total_pings > 0
          ? ((u.successful_pings / u.total_pings) * 100).toFixed(1) + '%'
          : 'N/A';
        const lastStatus = u.last_status != null ? String(u.last_status) : '--';
        const lastTime = u.last_response_time != null ? u.last_response_time + 'ms' : '--';
        return {
          ID: u.id,
          URL: u.url.length > 40 ? u.url.slice(0, 37) + '...' : u.url,
          Active: u.is_active ? 'Yes' : 'No',
          Status: lastStatus,
          Response: lastTime,
          Uptime: uptime,
          Failures: u.consecutive_failures,
        };
      });
      console.table(rows);
    }).catch(err => { console.error(`Error: ${err.message}`); process.exit(1); });
  });

// --- status ---
program
  .command('status <id>')
  .description('Show detailed status for a URL')
  .action((id) => {
    withDb(() => {
      const stats = urlService.getStats(parseInt(id));
      console.log(`\n  URL:           ${stats.url}`);
      console.log(`  ID:            ${stats.id}`);
      console.log(`  Active:        ${stats.is_active ? 'Yes' : 'No'}`);
      console.log(`  Interval:      ${stats.interval_seconds}s`);
      console.log(`  Timeout:       ${stats.timeout_ms}ms`);
      console.log(`  Last Ping:     ${stats.last_ping_at || 'Never'}`);
      console.log(`  Last Status:   ${stats.last_status ?? '--'}`);
      console.log(`  Last Response: ${stats.last_response_time != null ? stats.last_response_time + 'ms' : '--'}`);
      console.log(`  Uptime:        ${stats.uptimePercent}%`);
      console.log(`  Total Pings:   ${stats.total_pings}`);
      console.log(`  Successful:    ${stats.successful_pings}`);
      console.log(`  Consecutive Failures: ${stats.consecutive_failures}`);
      console.log(`  Avg Response (24h):   ${stats.avgResponseTime != null ? stats.avgResponseTime + 'ms' : '--'}`);
      console.log(`  Min Response (24h):   ${stats.minResponseTime != null ? stats.minResponseTime + 'ms' : '--'}`);
      console.log(`  Max Response (24h):   ${stats.maxResponseTime != null ? stats.maxResponseTime + 'ms' : '--'}`);
      console.log('');
    }).catch(err => { console.error(`Error: ${err.message}`); process.exit(1); });
  });

// --- toggle ---
program
  .command('toggle <id>')
  .description('Toggle a URL active/inactive')
  .action((id) => {
    withDb(() => {
      const toggled = urlService.toggleActive(parseInt(id));
      console.log(`URL #${id} is now ${toggled.is_active ? 'ACTIVE' : 'PAUSED'}`);
    }).catch(err => { console.error(`Error: ${err.message}`); process.exit(1); });
  });

// --- history ---
program
  .command('history <id>')
  .description('Show recent ping history for a URL')
  .option('-l, --limit <count>', 'Number of records to show', '20')
  .action((id, opts) => {
    withDb(() => {
      const history = urlService.getHistory(parseInt(id), parseInt(opts.limit));
      if (history.length === 0) {
        console.log('No ping history yet.');
        return;
      }
      const rows = history.map(h => ({
        Time: h.pinged_at,
        Status: h.status_code ?? '--',
        Response: h.response_time != null ? h.response_time + 'ms' : '--',
        Result: h.success ? 'OK' : 'FAIL',
        Error: h.error_message || '',
      }));
      console.table(rows);
    }).catch(err => { console.error(`Error: ${err.message}`); process.exit(1); });
  });

program.parse();

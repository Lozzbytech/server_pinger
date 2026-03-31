const express = require('express');
const path = require('path');
const helmet = require('helmet');
const cors = require('cors');
const morgan = require('morgan');

const database = require('./config/database');
const apiRoutes = require('./routes/api.routes');
const pingerService = require('./services/pinger.service');
const urlService = require('./services/url.service');
const logger = require('./utils/logger');

const PORT = parseInt(process.env.PORT) || 3000;

async function main() {
  // Initialize database
  await database.initialize();
  database.startAutoPersist();

  // Create Express app
  const app = express();

  // Middleware
  app.use(helmet({ contentSecurityPolicy: false }));
  app.use(cors());
  app.use(morgan('short'));
  app.use(express.json());

  // Serve static dashboard
  app.use(express.static(path.join(__dirname, '..', 'public')));

  // API routes
  app.use('/api', apiRoutes);

  // Fallback: serve dashboard for non-API routes
  app.get('/{*path}', (req, res) => {
    res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
  });

  // Start server
  const server = app.listen(PORT, () => {
    logger.info(`Server Pinger running at http://localhost:${PORT}`);
  });

  // Initialize all active pingers
  pingerService.initializeAll();

  // Cleanup old history daily
  const cleanupInterval = setInterval(() => {
    try { urlService.cleanupOldHistory(90); } catch (e) { logger.error('Cleanup failed', { error: e.message }); }
  }, 24 * 60 * 60 * 1000);

  // Graceful shutdown
  function shutdown(signal) {
    logger.info(`Received ${signal}, shutting down gracefully...`);

    pingerService.shutdownAll();
    clearInterval(cleanupInterval);
    database.stopAutoPersist();

    server.close(() => {
      logger.info('HTTP server closed');
      database.close();
      logger.info('Shutdown complete');
      process.exit(0);
    });

    // Force exit after 5s
    setTimeout(() => {
      logger.error('Forced shutdown after timeout');
      database.close();
      process.exit(1);
    }, 5000);
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch(err => {
  logger.error('Fatal startup error', { error: err.message });
  process.exit(1);
});

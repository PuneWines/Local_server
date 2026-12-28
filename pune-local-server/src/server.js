const app = require('./app');
const { connectDB } = require('./config/db');
const logger = require('./config/logger');
const { port } = require('./config/env');
const scheduler = require('./services/scheduler');

process.on('uncaughtException', (err) => {
  logger.error(`Uncaught Exception: ${err.message}`);
  process.exit(1);
});

let server;

const start = async () => {
  server = app.listen(port, () => {
    logger.info(`Server running in ${process.env.NODE_ENV || 'development'} mode on port ${port} (TZ ${process.env.TZ})`);
  });

  // Neither of these may stop the server from serving the dashboard.
  connectDB();
  scheduler.start().catch((err) => logger.error(`Scheduler failed to start: ${err.message}`));
};

start();

process.on('unhandledRejection', (err) => {
  logger.error(`Unhandled Rejection: ${err.message}`);
  if (server) {
    server.close(() => process.exit(1));
  } else {
    process.exit(1);
  }
});

process.on('SIGTERM', () => {
  logger.info('SIGTERM received. Shutting down gracefully.');
  if (server) {
    server.close(() => logger.info('Process terminated.'));
  }
});

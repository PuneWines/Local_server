const fs = require('fs');
const winston = require('winston');
const path = require('path');
const { env } = require('./env');

const LOG_DIR = path.join(__dirname, '../../logs');
fs.mkdirSync(LOG_DIR, { recursive: true });

const logger = winston.createLogger({
  level: env === 'production' ? 'info' : 'debug',
  format: winston.format.combine(
    winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
    winston.format.errors({ stack: true }),
    winston.format.splat(),
    winston.format.json()
  ),
  defaultMeta: { service: 'pune-local-server' },
  transports: [
    new winston.transports.File({
      filename: path.join(__dirname, '../../logs/error.log'),
      level: 'error',
      maxsize: 5 * 1024 * 1024, // 5MB per file
      maxFiles: 5, // keep up to 5 rotated files, then delete oldest
    }),
    new winston.transports.File({
      filename: path.join(__dirname, '../../logs/combined.log'),
      maxsize: 5 * 1024 * 1024,
      maxFiles: 5,
    }),
  ],
});

// Console in every environment: on Render, stdout is where logs are read
// (files on the instance are lost on each restart). No colours in production.
logger.add(
  new winston.transports.Console({
    format: winston.format.combine(
      ...(env !== 'production' ? [winston.format.colorize()] : []),
      winston.format.printf(({ level, message, timestamp, stack }) => `${timestamp} [${level}]: ${stack || message}`)
    ),
  })
);

module.exports = logger;

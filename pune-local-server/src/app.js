const path = require('path');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const compression = require('compression');
const cookieParser = require('cookie-parser');
const xss = require('xss-clean');
const hpp = require('hpp');
const rateLimit = require('express-rate-limit');

const { env, clientUrl } = require('./config/env');
const logger = require('./config/logger');
const routes = require('./routes');
const notFound = require('./middlewares/notFound');
const errorHandler = require('./middlewares/errorHandler');
const basicAuth = require('./middlewares/basicAuth');

const app = express();

// Behind Render's proxy: use X-Forwarded-For for the real client IP (rate limiting).
if (String(process.env.TRUST_PROXY).toLowerCase() === 'true') app.set('trust proxy', 1);

app.use(helmet());
app.use(
  cors({
    origin: clientUrl,
    credentials: true,
  })
);

const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: 'Too many requests from this IP, please try again later.',
});
app.use('/api', limiter);

app.use(express.json({ limit: '10kb' }));
app.use(express.urlencoded({ extended: true, limit: '10kb' }));
app.use(cookieParser());
app.use(xss());
app.use(hpp());
app.use(compression());

if (env !== 'test') {
  app.use(
    morgan('combined', {
      stream: { write: (message) => logger.info(message.trim()) },
    })
  );
}

// Password-protect the monitor (page + API) when MONITOR_PASSWORD is set, and
// the stock reports too when REPORTS_REQUIRE_AUTH=true (set on Render).
app.use('/api/v1/monitor', basicAuth);
if (String(process.env.REPORTS_REQUIRE_AUTH).toLowerCase() === 'true') app.use('/api/v1/reports', basicAuth);

app.use('/api/v1', routes);

// Sync monitoring dashboard (static page, talks to /api/v1/monitor)
app.use('/monitor', basicAuth, express.static(path.join(__dirname, '../public/monitor')));

app.get('/', (req, res) => {
  res.status(200).json({ success: true, message: 'Welcome to Pune Local Server API' });
});

app.use(notFound);
app.use(errorHandler);

module.exports = app;

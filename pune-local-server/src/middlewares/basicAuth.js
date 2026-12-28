const crypto = require('crypto');

// HTTP Basic Auth for the monitor dashboard (and, optionally, reports) when the
// server is reachable from the internet (Render). The browser shows its own
// login prompt; same-origin fetch() calls reuse the credentials automatically.
//
//   MONITOR_USER      (default "admin")
//   MONITOR_PASSWORD  if unset, no login is required (fine on a local network only)

const safeEqual = (a, b) => {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
};

const basicAuth = (req, res, next) => {
  const password = process.env.MONITOR_PASSWORD;
  if (!password) return next();
  const user = process.env.MONITOR_USER || 'admin';

  const header = req.get('authorization') || '';
  if (header.startsWith('Basic ')) {
    const [u, ...rest] = Buffer.from(header.slice(6), 'base64').toString('utf8').split(':');
    if (safeEqual(u, user) && safeEqual(rest.join(':'), password)) return next();
  }
  res.set('WWW-Authenticate', 'Basic realm="Stock Sync Monitor", charset="UTF-8"');
  return res.status(401).json({ success: false, message: 'Login required' });
};

module.exports = basicAuth;

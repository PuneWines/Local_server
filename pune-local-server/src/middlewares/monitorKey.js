const crypto = require('crypto');
const ApiError = require('../utils/ApiError');

// Guards actions on the /monitor dashboard (re-sync, live compare).
// If MONITOR_ADMIN_KEY is set in .env, the request must send it in the
// x-monitor-key header. If it is not set, actions are open (local network only).
const requireMonitorKey = (req, res, next) => {
  const expected = process.env.MONITOR_ADMIN_KEY;
  if (!expected) return next();
  const given = String(req.get('x-monitor-key') || '');
  const ok = given.length === expected.length
    && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
  return ok ? next() : next(new ApiError(401, 'Invalid or missing monitor key'));
};

module.exports = requireMonitorKey;

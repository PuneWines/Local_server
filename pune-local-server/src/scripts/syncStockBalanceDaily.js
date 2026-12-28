require('dotenv').config();
const logger = require('../config/logger');
const stores = require('../config/stores');
const { dateRange } = require('../services/syncRunner');
const { runSync } = require('../services/syncJob');

// Stock balance sync: SQL Server (each store) -> Supabase stock_balance.
// On Render this runs automatically inside the server (src/services/scheduler.js);
// this script is for manual runs and for machines using Task Scheduler / cron.
//
// Modes:
//   (default) full   today + last SYNC_LOOKBACK_DAYS + any failed/missing date
//                    in the last SYNC_HEAL_DAYS.
//   --heal           today + failed/missing dates only (fast).
//
// Options:
//   YYYY-MM-DD                 sync only that date (can repeat)
//   --from=YYYY-MM-DD [--to=]  sync a date range (to defaults to today)
//   --store="A,B"              only these stores (names as in stores.json)
//   --days=15                  override SYNC_LOOKBACK_DAYS for this run

const args = process.argv.slice(2);
const getFlag = (name) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : null;
};
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '');

const fail = (msg) => {
  logger.error(msg);
  process.exit(1);
};

(async () => {
  const storeNames = (getFlag('store') || '').split(',').map((n) => n.trim()).filter(Boolean);
  const unknown = storeNames.filter((n) => !stores.some((s) => s.name.toUpperCase() === n.toUpperCase()));
  if (unknown.length) fail(`Unknown store(s): ${unknown.join(', ')}. Known stores: ${stores.map((s) => s.name).join(', ')}`);

  let explicitDates = args.filter(isDate);
  const from = getFlag('from');
  if (from) {
    const to = getFlag('to') || new Date().toLocaleDateString('en-CA');
    if (!isDate(from) || !isDate(to)) fail('--from/--to must be YYYY-MM-DD');
    explicitDates = explicitDates.concat(dateRange(from, to));
  }

  const summary = await runSync({
    mode: args.includes('--heal') ? 'heal' : 'full',
    storeNames,
    explicitDates,
    lookbackDays: Number(getFlag('days')) || null,
  });
  process.exit(summary.status === 'success' ? 0 : 1);
})().catch((err) => fail(`Sync crashed: ${err.stack || err.message}`));

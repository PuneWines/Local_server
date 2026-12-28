const fs = require('fs');
const path = require('path');
const logger = require('../config/logger');
const supabase = require('../config/supabase');
const stores = require('../config/stores');
const { HOST } = require('./syncLock');
const { planDates, runStore, LOOKBACK_DAYS } = require('./syncRunner');

// One complete sync run over several stores. Used by the CLI script
// (src/scripts/syncStockBalanceDaily.js) and the built-in scheduler.
//
// History goes to Supabase sync_runs (survives restarts on Render) and, as a
// local copy, to logs/last_run_status.json + logs/run_history.jsonl.

const LOG_DIR = path.join(__dirname, '../../logs');
const STATUS_FILE = path.join(LOG_DIR, 'last_run_status.json');
const HISTORY_FILE = path.join(LOG_DIR, 'run_history.jsonl');

let runsTableWarned = false;
const warnRuns = (error) => {
  if (!runsTableWarned) {
    runsTableWarned = true;
    logger.warn(`sync_runs not available (${error.message}) — run history is kept only in local files. Run supabase/migrations/004_sync_runs_and_locks.sql.`);
  }
};

const compactStores = (list) => list.map((s) => ({
  store: s.store,
  status: s.status,
  dates: (s.targetDate ? 1 : 0) + s.verified.length,
  failed: s.failedDates.length,
  error: s.error,
}));

const insertRunRow = async (row) => {
  const { data, error } = await supabase.from('sync_runs').insert(row).select('id').single();
  if (error) {
    warnRuns(error);
    return null;
  }
  return data.id;
};

const updateRunRow = async (id, row) => {
  if (!id) return;
  const { error } = await supabase.from('sync_runs').update(row).eq('id', id);
  if (error) warnRuns(error);
};

const writeLocalFiles = (summary, modeLabel) => {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.writeFileSync(STATUS_FILE, JSON.stringify(summary, null, 2));
    fs.appendFileSync(HISTORY_FILE, `${JSON.stringify({
      runAt: summary.runAt,
      mode: modeLabel,
      trigger: summary.trigger,
      status: summary.status,
      durationMs: summary.durationMs,
      stores: compactStores(summary.stores),
    })}\n`);
  } catch (err) {
    logger.warn(`Could not write local run files: ${err.message}`);
  }
};

/**
 * @param {object} opts
 * @param {'full'|'heal'} [opts.mode]
 * @param {string[]} [opts.storeNames]   only these stores (default all)
 * @param {string[]} [opts.explicitDates]
 * @param {number}   [opts.lookbackDays]
 * @param {string}   [opts.trigger]       cron | heal | manual | scheduler-full | scheduler-heal
 */
const runSync = async ({
  mode = 'full', storeNames = null, explicitDates = [], lookbackDays = null, trigger = null,
} = {}) => {
  const startedAt = Date.now();
  const selected = storeNames && storeNames.length
    ? stores.filter((s) => storeNames.map((n) => n.toUpperCase()).includes(s.name.toUpperCase()))
    : stores;
  const lookback = lookbackDays || LOOKBACK_DAYS();
  const startDate = process.env.SYNC_START_DATE || null;
  const dates = [...new Set(explicitDates || [])];
  const trig = trigger || (dates.length ? 'manual' : (mode === 'heal' ? 'heal' : 'cron'));

  let modeLabel;
  if (dates.length) modeLabel = `explicit dates (${dates.length})`;
  else if (mode === 'heal') modeLabel = 'heal (today + failed/missing dates)';
  else if (startDate) modeLabel = `full verify from ${startDate}`;
  else modeLabel = `full verify, last ${lookback} days`;

  const plan = await planDates(selected, {
    mode, explicitDates: dates, startDate, lookbackDays: lookback,
  });
  logger.info(`Sync started — mode: ${modeLabel}, trigger: ${trig}, stores: ${selected.map((s) => `${s.name}(${plan[s.name].length}d)`).join(', ')}`);

  const summary = {
    runAt: new Date(startedAt).toISOString(),
    status: 'running',
    backfillMode: modeLabel,
    trigger: trig,
    host: HOST,
    storeFilter: storeNames && storeNames.length ? selected.map((s) => s.name) : 'all',
    stores: [],
    durationMs: null,
  };

  const runId = await insertRunRow({
    run_at: summary.runAt, mode: modeLabel, trigger: trig, status: 'running', host: HOST, stores: [],
  });

  for (const store of selected) {
    // eslint-disable-next-line no-await-in-loop
    const storeSummary = await runStore(store, plan[store.name], { trigger: trig, wait: true });
    summary.stores.push(storeSummary);
    // eslint-disable-next-line no-await-in-loop
    await updateRunRow(runId, { stores: compactStores(summary.stores) });
  }

  summary.durationMs = Date.now() - startedAt;
  summary.status = summary.stores.every((s) => s.status === 'success') ? 'success' : 'partial_failure';

  await updateRunRow(runId, { status: summary.status, duration_ms: summary.durationMs, stores: compactStores(summary.stores) });
  writeLocalFiles(summary, modeLabel);

  logger.info(`Sync finished in ${(summary.durationMs / 1000).toFixed(1)}s, status: ${summary.status}`);
  return summary;
};

module.exports = { runSync };

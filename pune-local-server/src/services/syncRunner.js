const logger = require('../config/logger');
const { getPool } = require('../config/mssqlPool');
const { syncStockBalanceForDate } = require('./syncService');
const ledger = require('./syncLedger');
const lock = require('./syncLock');

// Shared by the scheduled script and the /monitor dashboard.
//
// Which dates get synced for a store:
//   full mode (nightly): today + the last SYNC_LOOKBACK_DAYS + heal candidates
//   heal mode (every few hours): today + heal candidates only — quick
//   heal candidates: any date in the last SYNC_HEAL_DAYS that the ledger says
//   is not 'success' (failed / interrupted / never synced). This is what makes
//   "server was off that day" fix itself on the next run, with no one needing
//   to notice.

const LOOKBACK_DAYS = () => Number(process.env.SYNC_LOOKBACK_DAYS) || 7;
const HEAL_DAYS = () => Number(process.env.SYNC_HEAL_DAYS) || 30;
const HEAL_MAX_PER_RUN = () => Number(process.env.SYNC_HEAL_MAX_PER_RUN) || 15;

// Local calendar date (not UTC) — toISOString() alone would roll back a day
// for IST around midnight/early morning.
const localDateStr = (d) => {
  const offsetMs = d.getTimezoneOffset() * 60000;
  return new Date(d.getTime() - offsetMs).toISOString().slice(0, 10);
};

const daysAgo = (n) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return localDateStr(d);
};

const dateRange = (fromStr, toStr) => {
  const dates = [];
  const end = new Date(`${toStr}T00:00:00`);
  for (let d = new Date(`${fromStr}T00:00:00`); d <= end; d.setDate(d.getDate() + 1)) {
    dates.push(localDateStr(d));
  }
  return dates;
};

const lastNDays = (n) => (n > 0 ? dateRange(daysAgo(n), daysAgo(1)) : []);

// Dates in the heal window (excluding today) whose ledger entry is missing or not success.
const healCandidates = (storeName, ledgerRows) => {
  const byDate = new Map(ledgerRows.filter((r) => r.store_name === storeName).map((r) => [r.snapshot_date, r]));
  return lastNDays(HEAL_DAYS())
    .filter((d) => {
      const entry = byDate.get(d);
      return !entry || entry.status !== 'success';
    })
    .reverse() // newest first: recent gaps matter most
    .slice(0, HEAL_MAX_PER_RUN());
};

// Returns { [storeName]: [dates oldest-first] }.
const planDates = async (stores, { mode = 'full', explicitDates = null, startDate = null, lookbackDays = null } = {}) => {
  const today = daysAgo(0);
  if (explicitDates && explicitDates.length) {
    return Object.fromEntries(stores.map((s) => [s.name, [...explicitDates].sort()]));
  }

  const { rows: ledgerRows, available } = await ledger.getRange(daysAgo(HEAL_DAYS()), today);

  const plan = {};
  stores.forEach((store) => {
    const dates = new Set([today]);
    if (mode === 'full') {
      const window = startDate ? dateRange(startDate, daysAgo(1)) : lastNDays(lookbackDays || LOOKBACK_DAYS());
      window.forEach((d) => dates.add(d));
    }
    if (available) {
      healCandidates(store.name, ledgerRows).forEach((d) => dates.add(d));
    } else if (mode === 'heal') {
      // no ledger yet: fall back to re-checking the lookback window
      lastNDays(lookbackDays || LOOKBACK_DAYS()).forEach((d) => dates.add(d));
    }
    plan[store.name] = [...dates].sort();
  });
  return plan;
};

const CONNECTION_ERROR = /failed to connect|could not connect|ECONNRESET|ETIMEDOUT|ESOCKET|ECONNREFUSED|EHOSTUNREACH|connection is closed/i;

// Quick "can we reach this store's SQL Server at all" check.
const checkSource = async (store, timeoutMs = 15000) => {
  const started = Date.now();
  const timeout = new Promise((_, reject) => {
    setTimeout(() => reject(new Error(`no response within ${timeoutMs / 1000}s`)), timeoutMs).unref();
  });
  try {
    const pool = await Promise.race([getPool(store), timeout]);
    await Promise.race([pool.request().query('SELECT 1 AS ok'), timeout]);
    return { reachable: true, latencyMs: Date.now() - started };
  } catch (err) {
    return { reachable: false, error: err.message, latencyMs: Date.now() - started };
  }
};

// Syncs a list of dates for one store. A failed date is recorded and skipped;
// an unreachable store is detected up-front so we don't burn minutes of
// retries on every single date.
const runStore = async (store, dates, { trigger = 'manual', wait = true, onProgress = null } = {}) => {
  const summary = {
    store: store.name,
    status: 'running',
    targetDate: null,
    verified: [],
    failedDates: [],
    error: null,
  };
  const today = daysAgo(0);

  const got = wait ? await lock.acquireWait(store.name, trigger) : await lock.acquire(store.name, trigger);
  if (!got) {
    summary.status = 'failed';
    summary.error = 'Another sync is already running for this store';
    return summary;
  }

  try {
    let source = await checkSource(store);
    if (!source.reachable) {
      // one more try after a pause — short network blips are common
      await new Promise((r) => { setTimeout(r, 20000); });
      source = await checkSource(store);
    }
    if (!source.reachable) {
      const msg = `SQL Server unreachable: ${source.error}`;
      logger.error(`[${store.name}] ${msg} — marking ${dates.length} date(s) as failed, will retry next run`);
      for (const date of dates) {
        // eslint-disable-next-line no-await-in-loop
        await ledger.markFailed(store.name, date, { error: msg, durationMs: 0, trigger });
        summary.failedDates.push({ date, error: msg });
      }
      summary.status = 'failed';
      summary.error = msg;
      return summary;
    }

    for (const date of dates) {
      try {
        // renew the lock so a long run never lets it expire under us
        // eslint-disable-next-line no-await-in-loop
        await lock.acquire(store.name, trigger);
        // eslint-disable-next-line no-await-in-loop
        const r = await syncStockBalanceForDate(store, date, { trigger });
        const item = { date, rowCount: r.rowCount, staleRemoved: r.staleRemoved };
        if (date === today) summary.targetDate = item;
        else summary.verified.push(item);
        if (onProgress) onProgress({ date, ok: true, ...item });
      } catch (err) {
        logger.error(`[${store.name}] Failed ${date}: ${err.message}`);
        summary.failedDates.push({ date, error: err.message });
        if (onProgress) onProgress({ date, ok: false, error: err.message });

        // Store went offline mid-run? Don't spend ~1 min of retries on every
        // remaining date — mark them failed now; the next heal run retries.
        // eslint-disable-next-line no-await-in-loop
        if (CONNECTION_ERROR.test(err.message) && !(await checkSource(store)).reachable) {
          const remaining = dates.slice(dates.indexOf(date) + 1);
          const msg = `SQL Server went offline during the run: ${err.message}`;
          logger.error(`[${store.name}] ${msg} — skipping ${remaining.length} remaining date(s), will retry next run`);
          for (const d of remaining) {
            // eslint-disable-next-line no-await-in-loop
            await ledger.markFailed(store.name, d, { error: msg, durationMs: 0, trigger });
            summary.failedDates.push({ date: d, error: msg });
            if (onProgress) onProgress({ date: d, ok: false, error: msg });
          }
          break;
        }
      }
    }
    summary.status = summary.failedDates.length ? (summary.failedDates.length === dates.length ? 'failed' : 'partial') : 'success';
    return summary;
  } finally {
    await lock.release(store.name);
  }
};

module.exports = {
  planDates, runStore, checkSource, daysAgo, dateRange, localDateStr, LOOKBACK_DAYS, HEAL_DAYS,
};

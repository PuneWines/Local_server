const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const supabase = require('../config/supabase');
const logger = require('../config/logger');
const stores = require('../config/stores');
const reportService = require('./reportService');
const ledger = require('./syncLedger');
const lock = require('./syncLock');
const { fetchAllSupabaseRows, countSupabaseRows, mapRow } = require('./syncService');
const { runStore, checkSource, daysAgo, dateRange } = require('./syncRunner');
const scheduler = require('./scheduler');

const LOGS = path.join(__dirname, '../../logs');
const RUNNING_STALE_MS = 60 * 60 * 1000;

// ---- Supabase row counts per store/date -----------------------------------

const countsViaRpc = async (fromDate, toDate) => {
  const { data, error } = await supabase.rpc('stock_balance_daily_counts', { p_from: fromDate, p_to: toDate });
  if (error) throw error;
  const map = new Map();
  data.forEach((r) => map.set(`${r.store_name}|${r.snapshot_date}`, Number(r.row_count)));
  return map;
};

// Fallback when the migration's RPC isn't installed: one HEAD count per cell.
const countsViaHead = async (dates) => {
  const map = new Map();
  const jobs = [];
  stores.forEach((s) => dates.forEach((d) => jobs.push([s.name, d])));
  const CONCURRENCY = 8;
  for (let i = 0; i < jobs.length; i += CONCURRENCY) {
    // eslint-disable-next-line no-await-in-loop
    await Promise.all(jobs.slice(i, i + CONCURRENCY).map(async ([storeName, d]) => {
      map.set(`${storeName}|${d}`, await countSupabaseRows(storeName, d));
    }));
  }
  return map;
};

// ---- Cell classification ---------------------------------------------------
//
// synced      ledger success and Supabase still holds exactly that many rows
// drift       ledger success but Supabase row count has changed since
// running     sync in progress right now
// interrupted sync started but never finished (process died) — data may be partial
// stale       last refresh failed, but older rows are still in Supabase
// failed      never synced successfully; last attempt failed
// unverified  rows exist in Supabase but no ledger record (synced before the ledger existed)
// missing     nothing in Supabase, no record of any attempt

const classify = (entry, liveCount) => {
  if (!entry) return liveCount > 0 ? 'unverified' : 'missing';
  if (entry.status === 'running') {
    const age = Date.now() - new Date(entry.last_attempt_at).getTime();
    return age > RUNNING_STALE_MS ? 'interrupted' : 'running';
  }
  if (entry.status === 'success') return liveCount === entry.source_rows ? 'synced' : 'drift';
  // failed now, but Supabase still has rows from an earlier sync (possibly
  // from before the ledger existed): data is there, just not refreshed
  return liveCount > 0 ? 'stale' : 'failed';
};

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    return null;
  }
};

const readLocalHistory = (limit) => {
  try {
    const lines = fs.readFileSync(path.join(LOGS, 'run_history.jsonl'), 'utf8').trim().split('\n');
    return lines.slice(-limit).reverse().map((l) => {
      try { return JSON.parse(l); } catch (e) { return null; }
    }).filter(Boolean);
  } catch (err) {
    return [];
  }
};

// Run history: Supabase sync_runs (shared by every machine that syncs, and
// survives Render restarts); local file only if the table doesn't exist yet.
const readHistory = async (limit = 25) => {
  const { data, error } = await supabase
    .from('sync_runs')
    .select('*')
    .order('run_at', { ascending: false })
    .limit(limit);
  if (error) return { source: 'local', runs: readLocalHistory(limit) };
  return {
    source: 'supabase',
    runs: data.map((r) => ({
      runAt: r.run_at,
      mode: r.mode,
      trigger: r.trigger,
      status: r.status,
      durationMs: r.duration_ms,
      host: r.host,
      stores: r.stores || [],
    })),
  };
};

const getOverview = async (days) => {
  const today = daysAgo(0);
  const fromDate = daysAgo(days - 1);
  const dates = dateRange(fromDate, today);

  const { rows: ledgerRows, available: ledgerAvailable, error: ledgerError } = await ledger.getRange(fromDate, today);

  let counts;
  let countsSource = 'rpc';
  try {
    counts = await countsViaRpc(fromDate, today);
  } catch (err) {
    countsSource = 'per-cell';
    counts = await countsViaHead(dates);
  }

  const ledgerMap = new Map(ledgerRows.map((r) => [`${r.store_name}|${r.snapshot_date}`, r]));
  const [locks, history] = await Promise.all([lock.listLocks(stores.map((s) => s.name)), readHistory()]);

  const storeData = stores.map((store) => {
    const cells = dates.map((date) => {
      const key = `${store.name}|${date}`;
      const entry = ledgerMap.get(key) || null;
      const liveCount = counts.get(key) || 0;
      return {
        date,
        state: classify(entry, liveCount),
        openDay: date === today,
        supabaseRows: liveCount,
        sourceRows: entry ? entry.source_rows : null,
        lastSuccessAt: entry ? entry.last_success_at : null,
        lastAttemptAt: entry ? entry.last_attempt_at : null,
        lastError: entry ? entry.last_error : null,
        attempts: entry ? entry.attempts : 0,
        trigger: entry ? entry.trigger : null,
        durationMs: entry ? entry.duration_ms : null,
      };
    });

    const tally = cells.reduce((acc, c) => ({ ...acc, [c.state]: (acc[c.state] || 0) + 1 }), {});
    const good = (tally.synced || 0);
    const lastSuccess = cells.map((c) => c.lastSuccessAt).filter(Boolean).sort().pop() || null;
    const latestFailure = cells
      .filter((c) => ['failed', 'stale', 'interrupted'].includes(c.state) && c.lastError)
      .sort((a, b) => (a.lastAttemptAt < b.lastAttemptAt ? 1 : -1))[0];
    const runningLock = locks[store.name];

    return {
      name: store.name,
      coveragePct: Math.round((good / dates.length) * 100),
      tally,
      lastSuccessAt: lastSuccess,
      latestError: latestFailure ? { date: latestFailure.date, error: latestFailure.lastError, at: latestFailure.lastAttemptAt } : null,
      syncingNow: runningLock ? { since: runningLock.since, by: runningLock.owner, host: runningLock.host } : null,
      cells,
    };
  });

  return {
    generatedAt: new Date().toISOString(),
    today,
    dates,
    ledgerAvailable,
    ledgerError: ledgerAvailable ? null : ledgerError,
    countsSource,
    stores: storeData,
    lastRun: history.runs[0] || readJson(path.join(LOGS, 'last_run_status.json')),
    history: history.runs,
    historySource: history.source,
    scheduler: scheduler.getStatus(),
  };
};

const getSourceHealth = async () => {
  const results = await Promise.all(stores.map(async (s) => ({ store: s.name, ...(await checkSource(s, 10000)) })));
  return { checkedAt: new Date().toISOString(), stores: results };
};

// ---- Live row-level comparison --------------------------------------------

const COMPARE_FIELDS = ['opening_qty', 'qty_in', 'qty_out', 'closing_qty', 'purchase_bottle_rate', 'mrp_bottle_rate'];
const SAMPLE = 50;
const same = (a, b) => {
  if (a === null || a === undefined || b === null || b === undefined) return (a ?? null) === (b ?? null);
  return Math.abs(Number(a) - Number(b)) < 1e-6;
};

const findStore = (name) => stores.find((s) => s.name === name);

const compare = async (storeName, dateStr) => {
  const store = findStore(storeName);
  const started = Date.now();

  const [sourceRaw, target, entry] = await Promise.all([
    reportService.getStockBalance({
      store, fromDate: dateStr, toDate: dateStr, shelfID: '2,4', reportFor: '2', dateMode: 'Y',
    }),
    fetchAllSupabaseRows(storeName, dateStr, ['item_id', 'item_description', ...COMPARE_FIELDS].join(',')),
    ledger.getEntry(storeName, dateStr),
  ]);
  const source = sourceRaw.map((r) => mapRow(r, dateStr, storeName));

  const targetMap = new Map(target.map((r) => [r.item_id, r]));
  const sourceIds = new Set(source.map((r) => r.item_id));

  const missingInSupabase = [];
  const valueMismatch = [];
  source.forEach((s) => {
    const t = targetMap.get(s.item_id);
    if (!t) {
      missingInSupabase.push({ item_id: s.item_id, item_description: s.item_description, closing_qty: s.closing_qty });
      return;
    }
    const diffs = COMPARE_FIELDS.filter((f) => !same(s[f], t[f])).map((f) => ({ field: f, sql: s[f], supabase: t[f] }));
    if (diffs.length) valueMismatch.push({ item_id: s.item_id, item_description: s.item_description, diffs });
  });
  const extraInSupabase = target
    .filter((t) => !sourceIds.has(t.item_id))
    .map((t) => ({ item_id: t.item_id, item_description: t.item_description, closing_qty: t.closing_qty }));

  const inSync = !missingInSupabase.length && !extraInSupabase.length && !valueMismatch.length;
  return {
    store: storeName,
    date: dateStr,
    checkedAt: new Date().toISOString(),
    durationMs: Date.now() - started,
    inSync,
    sourceRows: source.length,
    supabaseRows: target.length,
    missingInSupabase: { count: missingInSupabase.length, sample: missingInSupabase.slice(0, SAMPLE) },
    extraInSupabase: { count: extraInSupabase.length, sample: extraInSupabase.slice(0, SAMPLE) },
    valueMismatch: { count: valueMismatch.length, sample: valueMismatch.slice(0, SAMPLE) },
    ledger: entry,
  };
};

// ---- Re-sync jobs started from the dashboard -------------------------------

const jobs = new Map();
const MAX_JOBS_KEPT = 30;

const startResync = async (storeName, dates) => {
  const store = findStore(storeName);
  const locks = await lock.listLocks([store.name]);
  if (locks[store.name]) {
    return { conflict: true, message: `${store.name} is already syncing — wait for it to finish` };
  }

  const id = crypto.randomUUID();
  const job = {
    id,
    store: store.name,
    dates,
    status: 'running',
    startedAt: new Date().toISOString(),
    finishedAt: null,
    done: [],
    summary: null,
  };
  jobs.set(id, job);
  if (jobs.size > MAX_JOBS_KEPT) jobs.delete(jobs.keys().next().value);

  runStore(store, dates, {
    trigger: 'dashboard',
    wait: false,
    onProgress: (p) => job.done.push(p),
  })
    .then((summary) => {
      job.summary = summary;
      job.status = summary.status;
    })
    .catch((err) => {
      logger.error(`[${store.name}] Dashboard re-sync crashed: ${err.message}`);
      job.status = 'failed';
      job.summary = { error: err.message };
    })
    .finally(() => {
      job.finishedAt = new Date().toISOString();
    });

  return { job };
};

const getJob = (id) => jobs.get(id) || null;
const listJobs = () => [...jobs.values()].reverse();

module.exports = {
  getOverview, getSourceHealth, compare, startResync, getJob, listJobs, findStore,
};

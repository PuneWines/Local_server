const supabase = require('../config/supabase');
const logger = require('../config/logger');

// Writes/reads public.sync_ledger (see supabase/migrations/003_sync_ledger.sql).
// Ledger writes must never break a sync: if the table is missing or Supabase
// hiccups, we log a warning and carry on — the data sync itself matters more.

const TABLE = 'sync_ledger';
let missingTableWarned = false;

const isMissingTable = (error) =>
  error && (error.code === '42P01' || error.code === 'PGRST205' || /sync_ledger/i.test(error.message || '') && /not find|does not exist/i.test(error.message || ''));

const warn = (action, error) => {
  if (isMissingTable(error)) {
    if (!missingTableWarned) {
      missingTableWarned = true;
      logger.warn('sync_ledger table not found — run supabase/migrations/003_sync_ledger.sql in the Supabase SQL editor. Sync continues without the ledger.');
    }
    return;
  }
  logger.warn(`sync_ledger ${action} failed: ${error.message}`);
};

const getEntry = async (storeName, dateStr) => {
  const { data, error } = await supabase
    .from(TABLE)
    .select('*')
    .eq('store_name', storeName)
    .eq('snapshot_date', dateStr)
    .maybeSingle();
  if (error) {
    warn('read', error);
    return null;
  }
  return data;
};

const write = async (row) => {
  const { error } = await supabase.from(TABLE).upsert(row, { onConflict: 'store_name,snapshot_date' });
  if (error) warn('write', error);
};

const markRunning = async (storeName, dateStr, trigger) => {
  const prev = await getEntry(storeName, dateStr);
  await write({
    store_name: storeName,
    snapshot_date: dateStr,
    status: 'running',
    trigger,
    attempts: prev ? prev.attempts : 0,
    last_attempt_at: new Date().toISOString(),
    // keep the previous success info so "running" never hides that good data exists
    last_success_at: prev ? prev.last_success_at : null,
    source_rows: prev ? prev.source_rows : null,
    supabase_rows: prev ? prev.supabase_rows : null,
    last_error: prev ? prev.last_error : null,
  });
};

const markSuccess = async (storeName, dateStr, { sourceRows, supabaseRows, staleRemoved, durationMs, trigger }) => {
  const now = new Date().toISOString();
  await write({
    store_name: storeName,
    snapshot_date: dateStr,
    status: 'success',
    source_rows: sourceRows,
    supabase_rows: supabaseRows,
    stale_removed: staleRemoved,
    attempts: 0,
    last_error: null,
    trigger,
    duration_ms: durationMs,
    last_attempt_at: now,
    last_success_at: now,
  });
};

const markFailed = async (storeName, dateStr, { error, durationMs, trigger }) => {
  const prev = await getEntry(storeName, dateStr);
  await write({
    store_name: storeName,
    snapshot_date: dateStr,
    status: 'failed',
    last_error: String(error).slice(0, 1000),
    attempts: (prev ? prev.attempts : 0) + 1,
    trigger,
    duration_ms: durationMs,
    last_attempt_at: new Date().toISOString(),
    last_success_at: prev ? prev.last_success_at : null,
    source_rows: prev ? prev.source_rows : null,
    supabase_rows: prev ? prev.supabase_rows : null,
    stale_removed: prev ? prev.stale_removed : null,
  });
};

// All ledger rows between two dates (inclusive). Returns { rows, available }:
// available=false means the table does not exist yet (migration not run).
const getRange = async (fromDate, toDate, storeName = null) => {
  const rows = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    let q = supabase
      .from(TABLE)
      .select('*')
      .gte('snapshot_date', fromDate)
      .lte('snapshot_date', toDate)
      .order('snapshot_date', { ascending: true })
      .order('store_name', { ascending: true })
      .range(from, from + PAGE - 1);
    if (storeName) q = q.eq('store_name', storeName);
    // eslint-disable-next-line no-await-in-loop
    const { data, error } = await q;
    if (error) {
      warn('range read', error);
      return { rows: [], available: !isMissingTable(error), error: error.message };
    }
    rows.push(...data);
    if (data.length < PAGE) break;
  }
  return { rows, available: true };
};

module.exports = { markRunning, markSuccess, markFailed, getEntry, getRange };

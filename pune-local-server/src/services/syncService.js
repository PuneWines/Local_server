const reportService = require('./reportService');
const supabase = require('../config/supabase');
const logger = require('../config/logger');
const ledger = require('./syncLedger');

// Smaller batches keep each upsert well under Supabase's statement timeout
// (500-row batches were timing out for larger stores like MADHURA).
const BATCH_SIZE = Number(process.env.SYNC_BATCH_SIZE) || 200;
const MIN_BATCH_SIZE = 25;
const RETRY_DELAYS_MS = [5000, 15000, 30000];

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// Retries transient failures (SQL Server connection drops, Supabase timeouts).
const withRetry = async (label, fn) => {
  for (let attempt = 0; ; attempt += 1) {
    try {
      // eslint-disable-next-line no-await-in-loop
      return await fn();
    } catch (err) {
      if (attempt >= RETRY_DELAYS_MS.length) throw err;
      const delay = RETRY_DELAYS_MS[attempt];
      logger.warn(`${label} failed (attempt ${attempt + 1}): ${err.message} — retrying in ${delay / 1000}s`);
      // eslint-disable-next-line no-await-in-loop
      await sleep(delay);
    }
  }
};

const isTimeout = (message) => /timeout|timed out|canceling statement/i.test(message || '');

// Upserts one batch; on a statement timeout it splits the batch in half and
// tries each half, down to MIN_BATCH_SIZE, before giving up.
const upsertBatch = async (store, batch, startRow) => {
  const { error } = await supabase
    .from('stock_balance')
    .upsert(batch, { onConflict: 'store_name,item_id,snapshot_date' });

  if (!error) return;

  if (isTimeout(error.message) && batch.length > MIN_BATCH_SIZE) {
    const half = Math.ceil(batch.length / 2);
    logger.warn(`[${store.name}] Upsert of ${batch.length} rows timed out at row ${startRow}, splitting into ${half}-row batches`);
    await upsertBatch(store, batch.slice(0, half), startRow);
    await upsertBatch(store, batch.slice(half), startRow + half);
    return;
  }

  throw new Error(`Supabase upsert failed for store "${store.name}" at batch starting row ${startRow}: ${error.message}`);
};

const toNumber = (v) => (v === null || v === undefined || v === '' ? null : Number(v));

const mapRow = (row, snapshotDate, storeName) => ({
  store_name: storeName,
  item_id: row.ItemID,
  snapshot_date: snapshotDate,
  item_description: row.ItemDescription,
  opening_qty: toNumber(row.OpeningQty),
  qty_in: toNumber(row.QtyIn),
  qty_out: toNumber(row.QtyOut),
  closing_qty: toNumber(row.ClosingQty),
  bottles_per_case: toNumber(row.BottlesPerCase),
  mls: toNumber(row.Mls),
  liquor_type_id: toNumber(row.LiquorTypeID),
  liquor_type: row.LiquorType,
  brand_id: toNumber(row.BrandID),
  brand_name: row.BrandName,
  sub_head_id: row.SubHeadID,
  subhead: row.Subhead,
  purchase_case_rate: toNumber(row.PurchaseCaseRate),
  purchase_bottle_rate: toNumber(row.PurchaseBottleRate),
  mrp_case_rate: toNumber(row.MRPCaseRate),
  mrp_bottle_rate: toNumber(row.MRPBottleRate),
  type1: row.Type1,
  type2: row.Type2,
  type3: row.Type3,
  type4: row.Type4,
  type5: row.Type5,
  type6: row.Type6,
  company_name: row.CompanyName,
  party_name: row.PartyName,
});

// Supabase returns at most 1000 rows per request, so page through.
const fetchAllSupabaseRows = async (storeName, dateStr, columns = 'item_id') => {
  const PAGE = 1000;
  const all = [];
  for (let from = 0; ; from += PAGE) {
    // eslint-disable-next-line no-await-in-loop
    const { data, error } = await supabase
      .from('stock_balance')
      .select(columns)
      .eq('store_name', storeName)
      .eq('snapshot_date', dateStr)
      .order('item_id', { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) {
      throw new Error(`Supabase read failed for store "${storeName}" on ${dateStr}: ${error.message}`);
    }
    all.push(...data);
    if (data.length < PAGE) break;
  }
  return all;
};

const countSupabaseRows = async (storeName, dateStr) => {
  const { count, error } = await supabase
    .from('stock_balance')
    .select('item_id', { count: 'exact', head: true })
    .eq('store_name', storeName)
    .eq('snapshot_date', dateStr);
  if (error) {
    throw new Error(`Supabase count failed for store "${storeName}" on ${dateStr}: ${error.message}`);
  }
  return count;
};

// Removes rows Supabase still has for this store+date that no longer appear
// in the fresh SQL Server fetch — e.g. an item whose quantities were
// corrected down to zero-activity and dropped by the hasActivity filter.
// Without this, a stale row would sit in Supabase forever showing old,
// now-incorrect quantities.
const removeStaleRows = async (store, dateStr, currentItemIds) => {
  const existingRows = await fetchAllSupabaseRows(store.name, dateStr);

  const currentSet = new Set(currentItemIds);
  const staleItemIds = existingRows.map((r) => r.item_id).filter((id) => !currentSet.has(id));

  if (staleItemIds.length === 0) {
    return 0;
  }

  // delete in chunks so the IN (...) list / URL stays small
  for (let i = 0; i < staleItemIds.length; i += 100) {
    const chunk = staleItemIds.slice(i, i + 100);
    // eslint-disable-next-line no-await-in-loop
    const { error: deleteError } = await supabase
      .from('stock_balance')
      .delete()
      .eq('store_name', store.name)
      .eq('snapshot_date', dateStr)
      .in('item_id', chunk);

    if (deleteError) {
      throw new Error(`Supabase stale-row delete failed for store "${store.name}" on ${dateStr}: ${deleteError.message}`);
    }
  }

  logger.warn(`[${store.name}] Removed ${staleItemIds.length} stale row(s) for ${dateStr} (no longer match current SQL Server data)`);
  return staleItemIds.length;
};

const fetchSourceRows = (store, dateStr, { shelfID = '2,4', reportFor = '2', dateMode = 'Y' } = {}) =>
  withRetry(`[${store.name}] SQL Server fetch for ${dateStr}`, () => reportService.getStockBalance({
    store,
    fromDate: dateStr,
    toDate: dateStr,
    shelfID,
    reportFor,
    dateMode,
  }));

const doSync = async (store, dateStr, options) => {
  const rows = await fetchSourceRows(store, dateStr, options);
  const mapped = rows.map((r) => mapRow(r, dateStr, store.name));

  let synced = 0;
  for (let i = 0; i < mapped.length; i += BATCH_SIZE) {
    const batch = mapped.slice(i, i + BATCH_SIZE);
    // eslint-disable-next-line no-await-in-loop
    await withRetry(`[${store.name}] Supabase upsert for ${dateStr} (row ${i})`, () => upsertBatch(store, batch, i));
    synced += batch.length;
  }

  const staleRemoved = await withRetry(
    `[${store.name}] Stale-row cleanup for ${dateStr}`,
    () => removeStaleRows(store, dateStr, mapped.map((r) => r.item_id)),
  );

  // Read back what Supabase actually holds now, so the ledger records a
  // verified count rather than just what we tried to write.
  const supabaseRows = await withRetry(`[${store.name}] Supabase count for ${dateStr}`, () => countSupabaseRows(store.name, dateStr));
  if (supabaseRows !== mapped.length) {
    throw new Error(`Count mismatch after sync: SQL Server ${mapped.length} rows, Supabase ${supabaseRows} rows`);
  }

  return { rowCount: synced, staleRemoved, supabaseRows };
};

// Syncs one store for one date and records the outcome in sync_ledger.
// trigger: cron | heal | manual | dashboard (shown on the monitor page).
const syncStockBalanceForDate = async (store, dateStr, { trigger = 'manual', ...options } = {}) => {
  const startedAt = Date.now();
  await ledger.markRunning(store.name, dateStr, trigger);

  try {
    const { rowCount, staleRemoved, supabaseRows } = await doSync(store, dateStr, options);
    const durationMs = Date.now() - startedAt;
    await ledger.markSuccess(store.name, dateStr, {
      sourceRows: rowCount, supabaseRows, staleRemoved, durationMs, trigger,
    });
    logger.info(`[${store.name}] Stock balance sync complete for ${dateStr}: ${rowCount} rows upserted, ${staleRemoved} stale removed`);
    return { store: store.name, date: dateStr, rowCount, staleRemoved };
  } catch (err) {
    await ledger.markFailed(store.name, dateStr, { error: err.message, durationMs: Date.now() - startedAt, trigger });
    throw err;
  }
};

module.exports = {
  syncStockBalanceForDate,
  fetchSourceRows,
  fetchAllSupabaseRows,
  countSupabaseRows,
  mapRow,
};

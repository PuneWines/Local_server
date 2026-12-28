const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const supabase = require('../config/supabase');
const logger = require('../config/logger');

// Per-store sync locks, so two processes — or two machines (Render + an old
// Windows task) — never sync the same store at the same time.
//
// Primary: Supabase sync_locks table (migration 004), which works across
// machines and survives restarts. Fallback: lock files under logs/locks, used
// only when the 004 migration hasn't been run yet.

const LOCK_TTL_SECONDS = 2 * 60 * 60; // renewed after every date, so only a dead process lets it expire
const HOLDER = `${os.hostname()}:${process.pid}:${crypto.randomBytes(4).toString('hex')}`;
const HOST = process.env.RENDER ? `render:${process.env.RENDER_SERVICE_NAME || os.hostname()}` : os.hostname();

let backend = null; // 'db' | 'file', decided on first use

const isMissing = (error) => error && (error.code === 'PGRST202' || error.code === '42883' || error.code === 'PGRST205' || error.code === '42P01');

// ---- file fallback -----------------------------------------------------------

const LOCK_DIR = path.join(__dirname, '../../logs/locks');
const lockPath = (storeName) => path.join(LOCK_DIR, `${storeName.replace(/[^A-Za-z0-9_-]+/g, '_')}.lock`);
const processAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
};
const fileRead = (storeName) => {
  try {
    const info = JSON.parse(fs.readFileSync(lockPath(storeName), 'utf8'));
    if (Date.now() - new Date(info.since).getTime() > LOCK_TTL_SECONDS * 1000 || !processAlive(info.pid)) return null;
    return info;
  } catch (err) {
    return null;
  }
};
const fileAcquire = (storeName, owner) => {
  fs.mkdirSync(LOCK_DIR, { recursive: true });
  const cur = fileRead(storeName);
  if (cur) return cur.holder === HOLDER;
  try {
    fs.rmSync(lockPath(storeName), { force: true });
    fs.writeFileSync(lockPath(storeName), JSON.stringify({
      pid: process.pid, holder: HOLDER, owner, host: HOST, since: new Date().toISOString(),
    }), { flag: 'wx' });
    return true;
  } catch (err) {
    return false;
  }
};
const fileRelease = (storeName) => {
  const info = fileRead(storeName);
  if (info && info.holder === HOLDER) fs.rmSync(lockPath(storeName), { force: true });
};

// ---- public API (all async) --------------------------------------------------

const useFile = (error) => {
  if (backend !== 'file') {
    backend = 'file';
    logger.warn(`sync_locks not available in Supabase (${error.message}) — using local lock files. Run supabase/migrations/004_sync_runs_and_locks.sql.`);
  }
};

// Takes the lock, or renews it if this process already holds it.
const acquire = async (storeName, owner) => {
  if (backend !== 'file') {
    const { data, error } = await supabase.rpc('acquire_sync_lock', {
      p_store: storeName, p_holder: HOLDER, p_owner: owner, p_host: HOST, p_ttl_seconds: LOCK_TTL_SECONDS,
    });
    if (!error) {
      backend = 'db';
      return data === true;
    }
    if (!isMissing(error)) throw new Error(`Could not take sync lock for ${storeName}: ${error.message}`);
    useFile(error);
  }
  return fileAcquire(storeName, owner);
};

const release = async (storeName) => {
  if (backend === 'file') return fileRelease(storeName);
  const { error } = await supabase.rpc('release_sync_lock', { p_store: storeName, p_holder: HOLDER });
  if (error) logger.warn(`Could not release sync lock for ${storeName}: ${error.message} (it expires on its own)`);
  return undefined;
};

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// Waits until the store is free (scheduled runs queue behind a dashboard re-sync).
const acquireWait = async (storeName, owner, maxWaitMs = 30 * 60 * 1000) => {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    // eslint-disable-next-line no-await-in-loop
    if (await acquire(storeName, owner)) return true;
    // eslint-disable-next-line no-await-in-loop
    await sleep(15000);
  }
  return false;
};

// Active (unexpired) locks: { [storeName]: { owner, host, since } }
const listLocks = async (storeNames) => {
  if (backend !== 'file') {
    const { data, error } = await supabase.from('sync_locks').select('*').gt('expires_at', new Date().toISOString());
    if (!error) {
      backend = backend || 'db';
      return Object.fromEntries(data.map((l) => [l.store_name, { owner: l.owner, host: l.host, since: l.since }]));
    }
    if (!isMissing(error)) return {};
    useFile(error);
  }
  return Object.fromEntries(storeNames.map((n) => [n, fileRead(n)]).filter(([, v]) => v));
};

module.exports = {
  acquire, acquireWait, release, listLocks, HOST,
};

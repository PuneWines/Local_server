const logger = require('../config/logger');
const supabase = require('../config/supabase');
const { runSync } = require('./syncJob');
const { localDateStr } = require('./syncRunner');

// Built-in sync scheduler for always-on hosts (Render). Replaces Windows Task
// Scheduler / cron there. Enabled with SCHEDULER_ENABLED=true.
//
//   full run  once a day at SYNC_FULL_AT (default 01:00 IST). If the server was
//             down at that time, it runs as soon as the server is back up.
//   heal run  every SYNC_HEAL_EVERY_HOURS (default 2) — today + failed/missing days.
//             The first heal runs a few minutes after startup, to catch up.
//
// Only one run at a time in this process; per-store locks in Supabase stop
// another machine from syncing the same store simultaneously.

const TICK_MS = 60 * 1000;
const STARTUP_DELAY_MS = 3 * 60 * 1000;

const enabled = () => String(process.env.SCHEDULER_ENABLED).toLowerCase() === 'true';
const fullAt = () => {
  const [h, m] = (process.env.SYNC_FULL_AT || '01:00').split(':').map(Number);
  return { h: h || 0, m: m || 0 };
};
const healEveryMs = () => (Number(process.env.SYNC_HEAL_EVERY_HOURS) || 2) * 60 * 60 * 1000;

const state = {
  enabled: false,
  startedAt: null,
  running: null, // { kind, since }
  lastFullDate: null,
  lastFullAt: null,
  lastHealAt: null,
  lastResult: null,
};

const minutesOfDay = (d) => d.getHours() * 60 + d.getMinutes();

// Did a scheduled full run already happen today (before a restart)?
const loadLastFull = async () => {
  const today = localDateStr(new Date());
  const { data, error } = await supabase
    .from('sync_runs')
    .select('run_at')
    .eq('trigger', 'scheduler-full')
    .order('run_at', { ascending: false })
    .limit(1);
  if (error || !data.length) return;
  state.lastFullAt = data[0].run_at;
  if (localDateStr(new Date(data[0].run_at)) === today) state.lastFullDate = today;
};

const run = async (kind) => {
  state.running = { kind, since: new Date().toISOString() };
  try {
    const summary = await runSync({ mode: kind, trigger: `scheduler-${kind}` });
    state.lastResult = { kind, status: summary.status, at: new Date().toISOString(), durationMs: summary.durationMs };
  } catch (err) {
    logger.error(`Scheduled ${kind} sync crashed: ${err.stack || err.message}`);
    state.lastResult = { kind, status: 'crashed', error: err.message, at: new Date().toISOString() };
  } finally {
    if (kind === 'full') state.lastFullAt = new Date().toISOString();
    state.lastHealAt = new Date().toISOString(); // a full run covers heal work too
    state.running = null;
  }
};

const tick = () => {
  if (state.running) return;
  const now = new Date();
  const today = localDateStr(now);
  const { h, m } = fullAt();

  if (state.lastFullDate !== today && minutesOfDay(now) >= h * 60 + m) {
    state.lastFullDate = today;
    run('full');
    return;
  }

  const sinceHeal = state.lastHealAt ? now - new Date(state.lastHealAt) : Infinity;
  const sinceStart = now - new Date(state.startedAt);
  if (sinceHeal >= healEveryMs() && sinceStart >= STARTUP_DELAY_MS) {
    run('heal');
  }
};

const nextFullAt = () => {
  const { h, m } = fullAt();
  const d = new Date();
  d.setHours(h, m, 0, 0);
  if (state.lastFullDate === localDateStr(new Date()) || d < new Date()) d.setDate(d.getDate() + 1);
  return d.toISOString();
};

const getStatus = () => ({
  ...state,
  nextFullAt: state.enabled ? nextFullAt() : null,
  nextHealAt: state.enabled
    ? new Date(Math.max(
      state.lastHealAt ? new Date(state.lastHealAt).getTime() + healEveryMs() : 0,
      new Date(state.startedAt).getTime() + STARTUP_DELAY_MS,
    )).toISOString()
    : null,
  fullAt: process.env.SYNC_FULL_AT || '01:00',
  healEveryHours: Number(process.env.SYNC_HEAL_EVERY_HOURS) || 2,
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
});

const start = async () => {
  if (!enabled()) {
    logger.info('Sync scheduler disabled (set SCHEDULER_ENABLED=true to run syncs inside the server)');
    return;
  }
  state.enabled = true;
  state.startedAt = new Date().toISOString();
  await loadLastFull().catch(() => {});
  const { h, m } = fullAt();
  logger.info(`Sync scheduler on — full run daily at ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')} (${getStatus().timezone}), heal every ${getStatus().healEveryHours}h`);
  setInterval(tick, TICK_MS);
};

module.exports = { start, getStatus };

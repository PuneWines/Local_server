const fs = require('fs');
const path = require('path');

const STATUS_FILE = path.join(__dirname, '../../logs/last_run_status.json');

if (!fs.existsSync(STATUS_FILE)) {
  console.log('No sync has run yet on this machine — status file not found.');
  process.exit(1);
}

const status = JSON.parse(fs.readFileSync(STATUS_FILE, 'utf8'));

console.log('========================================');
console.log('LAST SYNC RUN (ALL STORES)');
console.log('========================================');
console.log('Run at     :', status.runAt);
console.log('Status     :', status.status.toUpperCase());
console.log('Mode       :', status.backfillMode || 'n/a');
console.log('Stores     :', Array.isArray(status.storeFilter) ? status.storeFilter.join(', ') : 'all');
console.log('Duration   :', status.durationMs ? `${(status.durationMs / 1000).toFixed(1)}s` : 'n/a');
console.log('========================================');

(status.stores || []).forEach((s) => {
  console.log('');
  console.log(`Store: ${s.store}  [${s.status.toUpperCase()}]`);

  if (s.targetDate) {
    const stale = s.targetDate.staleRemoved ? `, ${s.targetDate.staleRemoved} stale removed` : '';
    console.log(`   Synced     : ${s.targetDate.date} -> ${s.targetDate.rowCount} rows${stale}`);
  }

  if (s.verified) {
    const changed = s.verified.filter((v) => v.staleRemoved > 0);
    console.log(`   Verified   : ${s.verified.length} day(s) checked against SQL Server`);
    if (changed.length) {
      console.log('   Corrections made:');
      changed.forEach((v) => console.log(`      - ${v.date}: ${v.staleRemoved} stale row(s) removed, ${v.rowCount} current rows`));
    } else {
      console.log('   Corrections made: none (all recent data already matched)');
    }
  }

  if (s.failedDates && s.failedDates.length) {
    console.log(`   FAILED DATES (${s.failedDates.length}):`);
    s.failedDates.forEach((f) => console.log(`      - ${f.date}: ${f.error}`));
  }

  if (s.error) {
    console.log('   ERROR      :', s.error);
  }
});

console.log('');
console.log('========================================');

process.exit(status.status === 'success' ? 0 : 1);

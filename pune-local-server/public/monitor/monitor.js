(() => {
  const API = '/api/v1/monitor';
  const REFRESH_MS = 60000;

  const STATES = {
    synced: { label: 'Synced', help: 'Synced successfully and Supabase still holds exactly the rows SQL Server returned.' },
    drift: { label: 'Count changed', help: 'Synced successfully, but the Supabase row count has changed since. Run a live compare.' },
    stale: { label: 'Old data', help: 'The last refresh failed (usually the store SQL Server was unreachable). Supabase still has older data for this day, so it may be outdated. It will be retried automatically.' },
    running: { label: 'Syncing', help: 'A sync for this day is in progress right now.' },
    interrupted: { label: 'Interrupted', help: 'A sync started but never finished (the process stopped). Data may be partial. Re-sync it.' },
    failed: { label: 'Failed', help: 'Never synced successfully. The last attempt failed, so Supabase has no data for this day.' },
    missing: { label: 'Missing', help: 'No data in Supabase and no sync attempt recorded.' },
    unverified: { label: 'Unverified', help: 'Supabase has rows, but they were synced before tracking started. A live compare or re-sync will verify them.' },
  };
  const NEEDS_ACTION = ['failed', 'missing', 'interrupted', 'stale', 'drift'];

  const $ = (id) => document.getElementById(id);
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { /* ignore */ } },
  };

  let data = null;
  let health = null;
  let timer = null;
  const pollers = new Map();

  // ---- helpers -------------------------------------------------------------

  const fmtTime = (iso) => {
    if (!iso) return '—';
    const d = new Date(iso);
    return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  };
  const ago = (iso) => {
    if (!iso) return 'never';
    const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
    if (s < 60) return `${s}s ago`;
    if (s < 3600) return `${Math.round(s / 60)}m ago`;
    if (s < 86400) return `${Math.round(s / 3600)}h ago`;
    return `${Math.round(s / 86400)}d ago`;
  };
  const fmtDate = (d) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });
  const dow = (d) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short' });
  const dur = (ms) => (ms == null ? '—' : ms < 60000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`);

  const toast = (msg, ms = 3500) => {
    const t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toast.t);
    toast.t = setTimeout(() => { t.hidden = true; }, ms);
  };

  const api = async (path, opts = {}) => {
    const headers = { 'Content-Type': 'application/json' };
    const key = store.get('monitorKey');
    if (key) headers['x-monitor-key'] = key;
    const res = await fetch(API + path, { ...opts, headers });
    let body = null;
    try { body = await res.json(); } catch (e) { /* non-JSON */ }
    if (!res.ok) {
      const err = new Error((body && body.message) || `Request failed (${res.status})`);
      err.status = res.status;
      throw err;
    }
    return body.data;
  };

  // ---- loading -------------------------------------------------------------

  const load = async () => {
    $('refresh').disabled = true;
    try {
      data = await api(`/overview?days=${$('range').value}`);
      render();
    } catch (e) {
      showBanner(`Could not load sync status: ${esc(e.message)}`, true);
    } finally {
      $('refresh').disabled = false;
    }
  };

  const loadHealth = async () => {
    try {
      health = await api('/source-health');
      if (data) { renderStores(); renderKpis(); }
    } catch (e) { /* keep last */ }
  };

  const schedule = () => {
    clearInterval(timer);
    if ($('auto').checked) timer = setInterval(() => { load(); }, REFRESH_MS);
  };

  // ---- rendering -----------------------------------------------------------

  const showBanner = (html, bad = false) => {
    const b = $('banner');
    b.innerHTML = html;
    b.className = `banner${bad ? ' bad' : ''}`;
    b.hidden = false;
  };

  const render = () => {
    $('banner').hidden = true;
    if (!data.ledgerAvailable) {
      showBanner('<strong>Sync tracking table not found.</strong> Run <code>supabase/migrations/003_sync_ledger.sql</code> once in the Supabase SQL editor. Until then every day shows as <em>Unverified</em> or <em>Missing</em> based on row counts only.');
    }
    $('updated').textContent = `Updated ${fmtTime(data.generatedAt)}`;
    renderKpis();
    renderLegend();
    renderMatrix();
    renderStores();
    renderHistory();
  };

  const renderKpis = () => {
    const cells = data.stores.flatMap((s) => s.cells);
    const closed = cells.filter((c) => !c.openDay);
    const synced = closed.filter((c) => c.state === 'synced').length;
    const pct = closed.length ? Math.round((synced / closed.length) * 100) : 0;
    const attention = cells.filter((c) => NEEDS_ACTION.includes(c.state)).length;
    const fullyOk = data.stores.filter((s) => s.cells.every((c) => c.state === 'synced')).length;
    const down = health ? health.stores.filter((h) => !h.reachable).length : null;
    const run = data.lastRun;
    const runCls = !run ? '' : run.status === 'success' ? 'good' : run.status === 'running' ? '' : 'bad';
    const sch = data.scheduler || {};
    const timeOnly = (iso) => (iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : '—');
    const schNote = !sch.enabled
      ? 'not running in this server (Task Scheduler / manual runs)'
      : sch.running
        ? `${esc(sch.running.kind)} run in progress since ${esc(timeOnly(sch.running.since))}`
        : `next heal ${esc(timeOnly(sch.nextHealAt))} · daily full at ${esc(sch.fullAt)} · every ${sch.healEveryHours}h`;

    $('kpis').innerHTML = [
      kpi('Coverage (closed days)', `${pct}%`, `${synced} of ${closed.length} store-days verified`, pct === 100 ? 'good' : pct >= 90 ? 'warn' : 'bad'),
      kpi('Need attention', attention, 'failed, missing, partial or old data', attention ? 'bad' : 'good'),
      kpi('Stores fully synced', `${fullyOk} / ${data.stores.length}`, `last ${data.dates.length} days`, fullyOk === data.stores.length ? 'good' : 'warn'),
      kpi('Store servers reachable', down === null ? '…' : `${health.stores.length - down} / ${health.stores.length}`, health ? `checked ${ago(health.checkedAt)}` : 'checking…', down === null ? '' : down ? 'bad' : 'good'),
      kpi('Last sync run', run ? ago(run.runAt) : '—', run ? `${esc(run.mode || run.backfillMode || '')} · ${esc(run.status.replace('_', ' '))}` : 'no run recorded yet', runCls),
      kpi('Auto-sync', sch.enabled ? (sch.running ? 'Running' : 'On') : 'Off', schNote, sch.enabled ? 'good' : 'warn'),
    ].join('');
  };
  const kpi = (label, value, note, cls) => `<div class="kpi ${cls || ''}"><div class="label">${esc(label)}</div><div class="value">${esc(value)}</div><div class="note">${note}</div></div>`;

  const renderLegend = () => {
    $('legend').innerHTML = Object.entries(STATES)
      .map(([k, v]) => `<span title="${esc(v.help)}"><i class="s-${k}"></i>${esc(v.label)}</span>`)
      .join('') + '<span><i class="s-synced open-mark" style="box-shadow: inset 0 -3px 0 var(--accent)"></i>Today (day still open)</span>';
  };

  const cellText = (c) => {
    if (c.state === 'running') return '⟳';
    if (c.state === 'failed' || c.state === 'missing') return c.state === 'failed' ? '✕' : '–';
    if (c.state === 'interrupted') return '!';
    return c.supabaseRows;
  };

  const renderMatrix = () => {
    const head = `<thead><tr><th></th>${data.dates.map((d) => `<th><span class="dow">${esc(dow(d))}</span>${esc(fmtDate(d))}</th>`).join('')}</tr></thead>`;
    const body = data.stores.map((s) => `<tr><th class="rowhead" scope="row">${esc(s.name)}<span class="pct">${s.coveragePct}% synced</span></th>${
      s.cells.map((c) => `<td><button class="cell s-${c.state}${c.openDay ? ' open' : ''}" data-store="${esc(s.name)}" data-date="${c.date}"
        title="${esc(`${s.name} · ${c.date} · ${STATES[c.state].label} · Supabase ${c.supabaseRows} rows${c.sourceRows != null ? ` / SQL ${c.sourceRows}` : ''}`)}">${esc(cellText(c))}</button></td>`).join('')
    }</tr>`).join('');
    $('matrix').innerHTML = head + `<tbody>${body}</tbody>`;
  };

  const renderStores = () => {
    $('stores').innerHTML = data.stores.map((s) => {
      const h = health && health.stores.find((x) => x.store === s.name);
      const dot = !h ? '' : h.reachable ? 'up' : 'down';
      const reach = !h ? 'checking…' : h.reachable ? `reachable (${h.latencyMs} ms)` : `unreachable — ${esc(h.error)}`;
      const gaps = s.cells.filter((c) => NEEDS_ACTION.includes(c.state) || c.state === 'unverified');
      const chips = Object.entries(s.tally)
        .sort((a, b) => b[1] - a[1])
        .map(([k, n]) => `<span class="chip s-${k}">${n} ${esc(STATES[k].label.toLowerCase())}</span>`).join('');
      return `<article class="store">
        <div class="store-head">
          <h3><span class="dot ${dot}"></span>${esc(s.name)}</h3>
          ${s.syncingNow ? `<span class="badge s-running" title="${esc(`${s.syncingNow.by || ''} on ${s.syncingNow.host || '?'}`)}">Syncing since ${esc(fmtTime(s.syncingNow.since))}</span>` : `<span class="badge ${s.coveragePct === 100 ? 's-synced' : s.coveragePct >= 80 ? 's-drift' : 's-failed'}">${s.coveragePct}%</span>`}
        </div>
        <div class="bar"><span style="width:${s.coveragePct}%"></span></div>
        <div class="chips">${chips}</div>
        <dl class="facts">
          <dt>SQL Server</dt><dd>${reach}</dd>
          <dt>Last success</dt><dd>${s.lastSuccessAt ? `${esc(fmtTime(s.lastSuccessAt))} (${ago(s.lastSuccessAt)})` : 'never'}</dd>
        </dl>
        ${s.latestError ? `<div class="err"><strong>${esc(s.latestError.date)}:</strong> ${esc(s.latestError.error)}</div>` : ''}
        <div class="actions">
          <button class="btn small" data-fix="${esc(s.name)}" ${gaps.length && !s.syncingNow ? '' : 'disabled'}>
            ${gaps.length ? `Fix ${gaps.length} gap${gaps.length > 1 ? 's' : ''}` : 'No gaps'}
          </button>
        </div>
      </article>`;
    }).join('');
  };

  const renderHistory = () => {
    const rows = data.history || [];
    if (!rows.length) {
      $('history').innerHTML = '<tr><td class="muted">No runs recorded yet. Runs appear here after the next sync.</td></tr>';
      return;
    }
    const badge = (st) => (st === 'success' ? 's-synced' : st === 'running' ? 's-running' : 's-failed');
    $('history').innerHTML = `<thead><tr><th>When</th><th>Mode</th><th>Where</th><th>Result</th><th>Duration</th><th>Stores</th></tr></thead><tbody>${
      rows.map((r) => `<tr>
        <td class="num">${esc(fmtTime(r.runAt))}<div class="muted">${ago(r.runAt)}</div></td>
        <td>${esc(r.mode)}<div class="muted">${esc(r.trigger || '')}</div></td>
        <td class="muted">${esc(r.host || '—')}</td>
        <td><span class="badge ${badge(r.status)}">${esc((r.status || '').replace('_', ' '))}</span></td>
        <td class="num">${dur(r.durationMs)}</td>
        <td>${r.stores.map((s) => `<span class="chip s-${s.status === 'success' ? 'synced' : s.status === 'partial' ? 'drift' : 'failed'}" title="${esc(s.error || '')}">${esc(s.store)} ${s.dates}d${s.failed ? ` · ${s.failed} failed` : ''}</span>`).join(' ')}</td>
      </tr>`).join('')
    }</tbody>`;
  };

  // ---- drawer --------------------------------------------------------------

  const openDrawer = (html) => {
    $('drawerBody').innerHTML = html;
    $('drawer').classList.add('open');
    $('drawer').setAttribute('aria-hidden', 'false');
    $('scrim').hidden = false;
  };
  const closeDrawer = () => {
    $('drawer').classList.remove('open');
    $('drawer').setAttribute('aria-hidden', 'true');
    $('scrim').hidden = true;
  };

  const showCell = (storeName, date) => {
    const s = data.stores.find((x) => x.name === storeName);
    const c = s && s.cells.find((x) => x.date === date);
    if (!c) return;
    const st = STATES[c.state];
    openDrawer(`
      <div>
        <p class="muted" style="margin:0">${esc(storeName)}</p>
        <h2 style="font-size:20px">${esc(new Date(`${date}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))}</h2>
      </div>
      <div class="statebox s-${c.state}"><strong>${esc(st.label)}.</strong> ${esc(st.help)}
        ${c.openDay ? '<br><em>This is today, so the numbers keep changing until the day closes. The next runs will refresh it.</em>' : ''}</div>
      <div class="compare-grid">
        ${kpi('SQL Server rows', c.sourceRows ?? '—', 'at last successful sync', '')}
        ${kpi('Supabase rows', c.supabaseRows, 'right now', '')}
        ${kpi('Failed attempts', c.attempts || 0, 'since last success', c.attempts ? 'bad' : '')}
      </div>
      <dl class="facts">
        <dt>Last success</dt><dd>${c.lastSuccessAt ? `${esc(fmtTime(c.lastSuccessAt))} (${ago(c.lastSuccessAt)})` : 'never'}</dd>
        <dt>Last attempt</dt><dd>${c.lastAttemptAt ? `${esc(fmtTime(c.lastAttemptAt))} via ${esc(c.trigger || '?')}, took ${dur(c.durationMs)}` : '—'}</dd>
      </dl>
      ${c.lastError ? `<div class="err"><strong>Last error:</strong> ${esc(c.lastError)}</div>` : ''}
      <div class="actions">
        <button class="btn" data-compare="${esc(storeName)}" data-date="${date}">Compare live with SQL Server</button>
        <button class="btn ghost" data-resync="${esc(storeName)}" data-date="${date}" ${s.syncingNow ? 'disabled' : ''}>Re-sync this day</button>
      </div>
      <div id="compareOut"></div>
    `);
  };

  const diffTable = (title, block, cols) => {
    if (!block.count) return '';
    const rows = block.sample.map((r) => `<tr>${cols.map((c) => `<td>${c.render ? c.render(r) : esc(r[c.key])}</td>`).join('')}</tr>`).join('');
    return `<details ${block.count <= 10 ? 'open' : ''}><summary>${esc(title)} (${block.count}${block.count > block.sample.length ? `, first ${block.sample.length} shown` : ''})</summary>
      <div class="table-wrap"><table class="list"><thead><tr>${cols.map((c) => `<th>${esc(c.label)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div></details>`;
  };

  const runCompare = async (storeName, date, btn) => {
    const out = $('compareOut');
    btn.disabled = true;
    out.innerHTML = '<p class="muted">Fetching from the store SQL Server and Supabase… this can take up to a minute.</p>';
    try {
      const r = await api(`/compare?store=${encodeURIComponent(storeName)}&date=${date}`);
      out.innerHTML = `
        <div class="statebox ${r.inSync ? 's-synced' : 's-failed'}"><strong>${r.inSync ? 'In sync.' : 'Differences found.'}</strong>
          SQL Server ${r.sourceRows} rows · Supabase ${r.supabaseRows} rows · checked in ${dur(r.durationMs)}</div>
        <div class="compare-grid">
          ${kpi('Missing in Supabase', r.missingInSupabase.count, 'in SQL, not in Supabase', r.missingInSupabase.count ? 'bad' : 'good')}
          ${kpi('Extra in Supabase', r.extraInSupabase.count, 'no longer in SQL', r.extraInSupabase.count ? 'warn' : 'good')}
          ${kpi('Value mismatches', r.valueMismatch.count, 'qty / rate differs', r.valueMismatch.count ? 'bad' : 'good')}
        </div>
        ${diffTable('Missing in Supabase', r.missingInSupabase, [{ key: 'item_id', label: 'Item' }, { key: 'item_description', label: 'Description' }, { key: 'closing_qty', label: 'Closing qty' }])}
        ${diffTable('Extra in Supabase', r.extraInSupabase, [{ key: 'item_id', label: 'Item' }, { key: 'item_description', label: 'Description' }, { key: 'closing_qty', label: 'Closing qty' }])}
        ${diffTable('Value mismatches', r.valueMismatch, [
          { key: 'item_id', label: 'Item' },
          { key: 'item_description', label: 'Description' },
          { label: 'Field: SQL → Supabase', render: (x) => x.diffs.map((d) => `${esc(d.field)}: ${esc(d.sql)} → ${esc(d.supabase)}`).join('<br>') },
        ])}
        ${r.inSync ? '' : '<p class="muted">Use <strong>Re-sync this day</strong> to make Supabase match SQL Server.</p>'}`;
    } catch (e) {
      out.innerHTML = `<div class="err">${e.status === 401 ? 'Admin key required. Click <strong>Key</strong> in the top bar.' : esc(e.message)}</div>`;
    } finally {
      btn.disabled = false;
    }
  };

  // ---- re-sync -------------------------------------------------------------

  const startResync = async (storeName, dates) => {
    const label = dates.length === 1 ? dates[0] : `${dates.length} days`;
    if (!window.confirm(`Re-sync ${storeName} for ${label}?\n\nThis re-reads the data from the store's SQL Server and overwrites it in Supabase.`)) return;
    try {
      const job = await api('/resync', { method: 'POST', body: JSON.stringify({ store: storeName, dates }) });
      toast(`Re-sync started for ${storeName} (${label})`);
      closeDrawer();
      trackJob(job);
      load();
    } catch (e) {
      toast(e.status === 401 ? 'Admin key required. Click "Key" in the top bar.' : e.message, 5000);
    }
  };

  const renderJobs = (list) => {
    $('jobsPanel').hidden = !list.length;
    $('jobs').innerHTML = `<div class="table-wrap"><table class="list"><thead><tr><th>Store</th><th>Started</th><th>Progress</th><th>Status</th></tr></thead><tbody>${
      list.map((j) => {
        const ok = j.done.filter((d) => d.ok).length;
        const bad = j.done.filter((d) => !d.ok);
        const cls = j.status === 'success' ? 's-synced' : j.status === 'running' ? 's-running' : j.status === 'partial' ? 's-drift' : 's-failed';
        return `<tr><td>${esc(j.store)}</td><td class="num">${esc(fmtTime(j.startedAt))}</td>
          <td class="num">${j.done.length} / ${j.dates.length} days (${ok} ok${bad.length ? `, ${bad.length} failed` : ''})
            ${bad.length ? `<div class="err">${bad.slice(0, 3).map((b) => `${esc(b.date)}: ${esc(b.error)}`).join('<br>')}</div>` : ''}
            ${j.summary && j.summary.error && !bad.length ? `<div class="err">${esc(j.summary.error)}</div>` : ''}</td>
          <td><span class="badge ${cls}">${esc(j.status)}</span></td></tr>`;
      }).join('')
    }</tbody></table></div>`;
  };

  const refreshJobs = async () => {
    try { renderJobs(await api('/jobs')); } catch (e) { /* ignore */ }
  };

  const trackJob = (job) => {
    if (pollers.has(job.id)) return;
    const t = setInterval(async () => {
      try {
        const j = await api(`/jobs/${job.id}`);
        await refreshJobs();
        if (j.status !== 'running') {
          clearInterval(t);
          pollers.delete(job.id);
          toast(`${j.store}: re-sync ${j.status}`);
          load();
        }
      } catch (e) {
        clearInterval(t);
        pollers.delete(job.id);
      }
    }, 4000);
    pollers.set(job.id, t);
    refreshJobs();
  };

  // ---- events --------------------------------------------------------------

  document.addEventListener('click', (e) => {
    const cell = e.target.closest('.cell');
    if (cell) return showCell(cell.dataset.store, cell.dataset.date);

    const cmp = e.target.closest('[data-compare]');
    if (cmp) return runCompare(cmp.dataset.compare, cmp.dataset.date, cmp);

    const rs = e.target.closest('[data-resync]');
    if (rs) return startResync(rs.dataset.resync, [rs.dataset.date]);

    const fix = e.target.closest('[data-fix]');
    if (fix) {
      const s = data.stores.find((x) => x.name === fix.dataset.fix);
      const dates = s.cells.filter((c) => NEEDS_ACTION.includes(c.state) || c.state === 'unverified').map((c) => c.date);
      if (dates.length) startResync(s.name, dates);
    }
    return undefined;
  });

  $('drawerClose').addEventListener('click', closeDrawer);
  $('scrim').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });

  $('refresh').addEventListener('click', () => { load(); loadHealth(); });
  $('range').addEventListener('change', () => { store.set('monitorRange', $('range').value); load(); });
  $('auto').addEventListener('change', schedule);
  $('keyBtn').addEventListener('click', () => {
    const current = store.get('monitorKey');
    const v = window.prompt('Admin key (MONITOR_ADMIN_KEY from the server .env). Leave empty to clear.', current ? '••••••' : '');
    if (v === null || v === '••••••') return;
    store.set('monitorKey', v.trim() || null);
    toast(v.trim() ? 'Key saved in this browser' : 'Key cleared');
  });

  const applyTheme = (t) => {
    if (t) document.documentElement.setAttribute('data-theme', t);
    else document.documentElement.removeAttribute('data-theme');
  };
  applyTheme(store.get('monitorTheme'));
  $('themeBtn').addEventListener('click', () => {
    const dark = document.documentElement.getAttribute('data-theme') === 'dark'
      || (!document.documentElement.getAttribute('data-theme') && window.matchMedia('(prefers-color-scheme: dark)').matches);
    const next = dark ? 'light' : 'dark';
    store.set('monitorTheme', next);
    applyTheme(next);
  });

  const savedRange = store.get('monitorRange');
  if (savedRange && [...$('range').options].some((o) => o.value === savedRange)) $('range').value = savedRange;

  load();
  loadHealth();
  refreshJobs();
  schedule();
  setInterval(loadHealth, 5 * REFRESH_MS);
})();

-- Run this once in Supabase Dashboard -> SQL Editor -> New query
--
-- sync_ledger: one row per store per date, recording what the sync job did.
-- It is the source of truth for "which day is synced and which isn't":
-- the sync job writes it, the /monitor dashboard reads it, and the self-heal
-- run (--heal) uses it to find failed or never-synced dates and retry them.

create table if not exists public.sync_ledger (
  store_name       text        not null,
  snapshot_date    date        not null,
  -- running  = a sync for this date started and has not finished (if it stays
  --            'running' for long, the process died mid-way: data may be partial)
  -- success  = SQL Server rows fetched and written to Supabase, counts match
  -- failed   = last attempt failed (see last_error); last_success_at tells
  --            whether older good data is still in Supabase
  status           text        not null check (status in ('running', 'success', 'failed')),
  source_rows      integer,            -- rows SQL Server returned (after the zero-activity filter)
  supabase_rows    integer,            -- rows in stock_balance for this store+date right after the sync
  stale_removed    integer,
  attempts         integer     not null default 0,   -- failed attempts since the last success
  last_error       text,
  trigger          text,               -- cron | heal | manual | dashboard
  duration_ms      integer,
  last_attempt_at  timestamptz not null default now(),
  last_success_at  timestamptz,
  primary key (store_name, snapshot_date)
);

create index if not exists idx_sync_ledger_status
  on public.sync_ledger (status, snapshot_date);

alter table public.sync_ledger enable row level security;

-- Row counts per store per date in one call, used by the dashboard to compare
-- what is actually in Supabase against what the ledger says was synced.
create or replace function public.stock_balance_daily_counts(p_from date, p_to date)
returns table (store_name text, snapshot_date date, row_count bigint)
language sql
stable
as $$
  select sb.store_name, sb.snapshot_date, count(*)::bigint
  from public.stock_balance sb
  where sb.snapshot_date between p_from and p_to
  group by sb.store_name, sb.snapshot_date
$$;

-- Only the backend (secret / service_role key) may call it.
revoke all on function public.stock_balance_daily_counts(date, date) from public, anon, authenticated;
grant execute on function public.stock_balance_daily_counts(date, date) to service_role;

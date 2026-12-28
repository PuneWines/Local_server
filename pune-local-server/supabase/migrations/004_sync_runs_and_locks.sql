-- Run this once in Supabase Dashboard -> SQL Editor -> New query
--
-- Needed for running the sync on a cloud host (Render), where local files are
-- wiped on every restart/deploy:
--   sync_runs   history of sync runs (shown on the /monitor dashboard)
--   sync_locks  per-store lock so two processes (or machines) never sync the
--               same store at once. Expired locks are taken over automatically.

create table if not exists public.sync_runs (
  id           bigint generated always as identity primary key,
  run_at       timestamptz not null default now(),
  mode         text,
  trigger      text,          -- cron | heal | manual | scheduler-full | scheduler-heal
  status       text,          -- success | partial_failure | running
  duration_ms  integer,
  host         text,          -- which machine ran it (render / windows pc / ...)
  stores       jsonb          -- per-store summary
);
create index if not exists idx_sync_runs_run_at on public.sync_runs (run_at desc);
alter table public.sync_runs enable row level security;

create table if not exists public.sync_locks (
  store_name  text primary key,
  holder      text not null,         -- unique id of the process holding it
  owner       text,                  -- what is running: scheduler-heal, dashboard, ...
  host        text,
  since       timestamptz not null default now(),
  expires_at  timestamptz not null
);
alter table public.sync_locks enable row level security;

-- Atomically take the lock if it is free, expired, or already ours (renewal).
create or replace function public.acquire_sync_lock(
  p_store text, p_holder text, p_owner text, p_host text, p_ttl_seconds integer
) returns boolean
language plpgsql
as $$
declare
  got boolean;
begin
  insert into public.sync_locks as l (store_name, holder, owner, host, since, expires_at)
  values (p_store, p_holder, p_owner, p_host, now(), now() + make_interval(secs => p_ttl_seconds))
  on conflict (store_name) do update
    set holder = excluded.holder,
        owner = excluded.owner,
        host = excluded.host,
        since = case when l.holder = excluded.holder then l.since else now() end,
        expires_at = excluded.expires_at
    where l.expires_at < now() or l.holder = excluded.holder
  returning true into got;
  return coalesce(got, false);
end;
$$;

create or replace function public.release_sync_lock(p_store text, p_holder text)
returns void
language sql
as $$
  delete from public.sync_locks where store_name = p_store and holder = p_holder;
$$;

revoke all on function public.acquire_sync_lock(text, text, text, text, integer) from public, anon, authenticated;
revoke all on function public.release_sync_lock(text, text) from public, anon, authenticated;
grant execute on function public.acquire_sync_lock(text, text, text, text, integer) to service_role;
grant execute on function public.release_sync_lock(text, text) to service_role;

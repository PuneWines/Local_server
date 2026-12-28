-- Run this once in Supabase Dashboard -> SQL Editor -> New query
-- Adds store_name to support multiple stores in one table, preserving
-- existing rows (all of which came from the FRIENDS store/server).

alter table public.stock_balance
  add column if not exists store_name text;

update public.stock_balance
  set store_name = 'FRIENDS'
  where store_name is null;

alter table public.stock_balance
  alter column store_name set not null;

-- Replace the old (item_id, snapshot_date) primary key with one that
-- includes store_name, since the same item_id can exist in multiple stores.
alter table public.stock_balance
  drop constraint if exists stock_balance_pkey;

alter table public.stock_balance
  add primary key (store_name, item_id, snapshot_date);

create index if not exists idx_stock_balance_store_date
  on public.stock_balance (store_name, snapshot_date);

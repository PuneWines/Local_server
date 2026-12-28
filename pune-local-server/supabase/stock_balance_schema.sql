-- Run this once in Supabase Dashboard -> SQL Editor -> New query
create table if not exists public.stock_balance (
  item_id             text not null,
  snapshot_date       date not null,
  item_description    text,
  opening_qty         numeric,
  qty_in              numeric,
  qty_out             numeric,
  closing_qty         numeric,
  bottles_per_case    integer,
  mls                 integer,
  liquor_type_id      integer,
  liquor_type         text,
  brand_id            integer,
  brand_name          text,
  sub_head_id         text,
  subhead             text,
  purchase_case_rate  numeric,
  purchase_bottle_rate numeric,
  mrp_case_rate       numeric,
  mrp_bottle_rate     numeric,
  type1               text,
  type2               text,
  type3               text,
  type4               text,
  type5               text,
  type6               text,
  company_name        text,
  party_name           text,
  synced_at           timestamptz not null default now(),
  primary key (item_id, snapshot_date)
);

create index if not exists idx_stock_balance_snapshot_date on public.stock_balance (snapshot_date);
create index if not exists idx_stock_balance_brand on public.stock_balance (brand_id);

-- Locked down by default: only the secret/service_role key (used by the
-- backend sync job) can read/write. The publishable/anon key gets nothing
-- unless you explicitly add a policy for it.
alter table public.stock_balance enable row level security;

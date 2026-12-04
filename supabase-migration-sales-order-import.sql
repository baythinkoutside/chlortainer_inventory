-- 2026-12-03: Import a QuickBooks sales order / packing slip PDF to create customer + order + LP.
-- Additive only. Applied to project mwvxbxbxwwmekdfwmfao via migration sales_order_import.

-- 1. Orders: ship-to address (can differ from the customer), ship date, the source PDF,
--    and which part-number scheme the PDF used ('old' = pre-9/16/2026 numbers, 'new').
alter table orders add column if not exists ship_to_name    text;
alter table orders add column if not exists ship_to_attn    text;
alter table orders add column if not exists ship_to_address text;
alter table orders add column if not exists ship_to_city    text;
alter table orders add column if not exists ship_to_state   text;
alter table orders add column if not exists ship_to_zip     text;
alter table orders add column if not exists ship_to_phone   text;
alter table orders add column if not exists ship_date       date;
alter table orders add column if not exists source_pdf_path text;
alter table orders add column if not exists part_numbering  text;
do $$ begin
  alter table orders add constraint orders_part_numbering_check check (part_numbering is null or part_numbering in ('old','new'));
exception when duplicate_object then null; end $$;

-- 2. App-wide settings (key/value). Staff read and write; fabricators have no access.
create table if not exists app_settings (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by text
);
alter table app_settings enable row level security;
do $$ begin
  create policy "staff all" on app_settings for all to authenticated
    using (jwt_role() <> 'fabricator') with check (jwt_role() <> 'fabricator');
exception when duplicate_object then null; end $$;

-- Temporary: TGO sales orders still print the old part numbers. Turn off when TGO converts.
insert into app_settings(key, value) values ('so_import_use_old_part_numbers', 'true'::jsonb)
on conflict (key) do nothing;

-- 3. Private bucket for the original sales-order PDFs (path: <order id>/<file name>).
insert into storage.buckets (id, name, public) values ('sales-orders', 'sales-orders', false)
on conflict (id) do nothing;
do $$ begin
  create policy "staff all sales-orders" on storage.objects for all to authenticated
    using (bucket_id = 'sales-orders' and jwt_role() <> 'fabricator')
    with check (bucket_id = 'sales-orders' and jwt_role() <> 'fabricator');
exception when duplicate_object then null; end $$;

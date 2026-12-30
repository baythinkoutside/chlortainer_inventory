-- One line per vessel, filled from the Job Control List (JCL).
-- order_lines: vessel facts copied from the JCL, plus the serial number given after hydro. No model needed.
-- orders.job_control: the last JCL uploaded (file, date, customer PO, its parts) so it can be compared with the packing slips.
-- Safe to run again.
alter table public.order_lines alter column vessel_model_id drop not null;
alter table public.order_lines
  add column if not exists vessel_no integer, add column if not exists vessel_type text,
  add column if not exists hand text, add column if not exists condition text,
  add column if not exists fabricator text, add column if not exists tgo_po text,
  add column if not exists delivery text, add column if not exists serial_no text,
  add column if not exists jcl_source text;
alter table public.order_lines drop constraint if exists order_lines_hand_check;
alter table public.order_lines add constraint order_lines_hand_check check (hand is null or hand in ('LH','RH'));
alter table public.order_lines drop constraint if exists order_lines_kind_check;
alter table public.order_lines add constraint order_lines_kind_check check (vessel_model_id is not null or vessel_type is not null);
alter table public.orders add column if not exists job_control jsonb;

-- Applied 2026-11-30 via Supabase MCP (migration parts_label_changed_at)
-- Stamps parts.label_changed_at whenever something printed on the part's bin label changes
-- (bin location, description, photo, UOM, min stock, old part number), so the Bin Labels tab
-- can list only the labels that need reprinting.
alter table public.parts add column if not exists label_changed_at timestamptz;

create or replace function public.parts_stamp_label_change() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.label_changed_at := coalesce(new.label_changed_at, now());
  elsif new.location       is distinct from old.location
     or new.description    is distinct from old.description
     or new.image_url      is distinct from old.image_url
     or new.uom            is distinct from old.uom
     or new.min_stock      is distinct from old.min_stock
     or new.legacy_part_no is distinct from old.legacy_part_no then
    new.label_changed_at := now();
  end if;
  return new;
end $$;

drop trigger if exists parts_label_change on public.parts;
create trigger parts_label_change before insert or update on public.parts
  for each row execute function public.parts_stamp_label_change();

create index if not exists parts_label_changed_idx on public.parts(label_changed_at);

-- Backfill: the 2026-11-30 bin relocation (latest location change per part from the audit log).
update public.parts p set label_changed_at = a.t
from (select entity_id, max(created_at) t from public.audit_log
      where entity_type = 'part' and details->>'field' = 'location'
      group by entity_id) a
where a.entity_id = p.id and p.label_changed_at is null;

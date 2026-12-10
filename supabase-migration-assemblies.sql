-- ChlorTainer Inventory System — Assemblies (bill of materials)
-- Additive only. An assembly is an ordinary part (e.g. CT-6204 Nitrogen Operating
-- Line - Complete Assembly) whose stock counts complete, built units. Its components
-- are ordinary parts too, so each keeps its own loose stock. Building an assembly
-- takes the components out of loose stock and adds built units; breaking one down
-- does the reverse. Both are logged in audit_log.
-- callout_no gives each component a stable position number so exploded-view
-- drawings of TGO-built assemblies can be keyed to this list later.

create table if not exists assembly_components (
  id                uuid primary key default gen_random_uuid(),
  assembly_part_id  text not null references parts(id) on update cascade on delete cascade,
  component_part_id text not null references parts(id) on update cascade,
  qty               numeric not null check (qty > 0),
  callout_no        integer,   -- balloon/position number, for exploded-view drawings later
  notes             text,
  created_at        timestamptz default now(),
  unique (assembly_part_id, component_part_id),
  check (assembly_part_id <> component_part_id)
);

create index if not exists idx_assembly_components_asm  on assembly_components(assembly_part_id);
create index if not exists idx_assembly_components_comp on assembly_components(component_part_id);

-- Same access as parts: signed-in staff, not fabricators.
alter table assembly_components enable row level security;
do $$ begin
  create policy "staff all" on assembly_components for all to authenticated
    using (jwt_role() <> 'fabricator') with check (jwt_role() <> 'fabricator');
exception when duplicate_object then null; end $$;

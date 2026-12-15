-- ChlorTainer Inventory System — Fabricator-held stock
-- Additive only. Some parts never sit on TGO's racks: vessel manufacturers
-- (McCutchen, Steel Structures, Johansing) keep them and ship them with the vessel,
-- or to each other. Such a part has parts.stocked_at = 'fabricator'; its quantity at
-- each fabricator lives in fabricator_stock, and parts.stock is kept equal to the
-- total so replenishment keeps working. Counts there are periodic, so each row keeps
-- when it was last counted.
-- On a license plate, a line with source 'fabricator' ships from item.from_fab. When
-- the plate is marked Shipped (from the staff app or the fabricator's screen) that
-- quantity comes off that fabricator's count; undoing Shipped puts it back.
-- (Drop-ship parts are unchanged: part_suppliers.ships_direct.)

alter table parts add column if not exists stocked_at text not null default 'warehouse';
do $$ begin
  alter table parts add constraint parts_stocked_at_chk check (stocked_at in ('warehouse','fabricator'));
exception when duplicate_object then null; end $$;

create table if not exists fabricator_stock (
  part_id       text not null references parts(id) on update cascade on delete cascade,
  fabricator_id text not null references fabricators(id) on update cascade on delete cascade,
  qty           integer not null default 0,
  counted_at    timestamptz,          -- last physical count reported
  updated_at    timestamptz not null default now(),
  updated_by    text,
  primary key (part_id, fabricator_id)
);
create index if not exists idx_fabricator_stock_fab on fabricator_stock(fabricator_id);

alter table fabricator_stock enable row level security;
do $$ begin
  create policy "staff all" on fabricator_stock for all to authenticated
    using (jwt_role() <> 'fabricator') with check (jwt_role() <> 'fabricator');
exception when duplicate_object then null; end $$;

-- parts.stock = total held at fabricators, for fabricator-stocked parts.
create or replace function public.fabricator_stock_sync_total()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare v_part text := coalesce(new.part_id, old.part_id);
begin
  update parts p set stock = coalesce((select sum(qty) from fabricator_stock f where f.part_id=v_part),0)
   where p.id=v_part and p.stocked_at='fabricator';
  if tg_op='UPDATE' and old.part_id<>new.part_id then
    update parts p set stock = coalesce((select sum(qty) from fabricator_stock f where f.part_id=old.part_id),0)
     where p.id=old.part_id and p.stocked_at='fabricator';
  end if;
  return null;
end $$;
drop trigger if exists fabricator_stock_total on fabricator_stock;
create trigger fabricator_stock_total after insert or update or delete on fabricator_stock
  for each row execute function public.fabricator_stock_sync_total();

-- Ship / un-ship a license plate: take fabricator-stock lines off (or back onto) the
-- shipping fabricator's count, and log it.
create or replace function public.lp_fabricator_stock_on_ship()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare was boolean; now_ boolean; sign int; it jsonb; q int;
begin
  was  := coalesce(old.status,'') in ('Shipped','Delivered');
  now_ := new.status in ('Shipped','Delivered');
  if was = now_ then return null; end if;
  sign := case when now_ then -1 else 1 end;
  for it in select * from jsonb_array_elements(coalesce(new.items,'[]'::jsonb)) loop
    continue when coalesce(it->>'source','')<>'fabricator' or coalesce(it->>'from_fab','')='';
    q := coalesce(nullif(it->>'qty','')::numeric,0)::int;
    continue when q<=0;
    insert into fabricator_stock(part_id,fabricator_id,qty,updated_at,updated_by)
      values (it->>'partId', it->>'from_fab', sign*q, now(), 'LP '||new.id)
      on conflict (part_id,fabricator_id) do update
        set qty=fabricator_stock.qty+excluded.qty, updated_at=now(), updated_by=excluded.updated_by;
    insert into audit_log(user_id,user_email,action,entity_type,entity_id,details)
      values (auth.uid(), coalesce(auth.jwt()->>'email','system'), 'fab_stock_ship','part',it->>'partId',
              jsonb_build_object('fabricator',it->>'from_fab','change',sign*q,'lp',new.id,'status',new.status));
  end loop;
  return null;
end $$;
drop trigger if exists lp_fabricator_stock on license_plates;
create trigger lp_fabricator_stock after update of status on license_plates
  for each row execute function public.lp_fabricator_stock_on_ship();

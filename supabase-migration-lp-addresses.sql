-- Sold To / Ship To / Deliver parts to on license plates.
-- 1) Fabricators get an address, so the office knows where the parts go.
-- 2) license_plates.addresses keeps a copy of all three when the plate leaves TGO, so later edits to the
--    order, customer or fabricator can't change a shipping record. While the plate is at TGO it is null and
--    the app reads the addresses live from the order. Same rules as lpAddresses() in src/App.jsx.
-- Safe to run again.
alter table public.fabricators
  add column if not exists contact text, add column if not exists phone text,
  add column if not exists address text, add column if not exists city text,
  add column if not exists state text, add column if not exists zip text;
alter table public.license_plates add column if not exists addresses jsonb;

create or replace function public.lp_freeze_addresses()
returns trigger language plpgsql security definer set search_path to 'public' as $function$
declare o record; c record; s record; f record; v_sold jsonb; v_ship jsonb; v_to jsonb; at_tgo boolean; was_tgo boolean;
begin
  at_tgo  := new.status in ('Open','Picking','Cancelled');
  was_tgo := tg_op='INSERT' or old.status in ('Open','Picking','Cancelled');
  if at_tgo then new.addresses := null; return new; end if;
  if not was_tgo then new.addresses := old.addresses; return new; end if;   -- already left: keep the copy
  select * into o from orders where id=new.order_id;
  select * into c from customers where id=coalesce(o.customer_id,new.customer_id);
  if c.id is not null then
    v_sold := jsonb_build_object('name',c.name,'attn',c.contact,'address',concat_ws(', ',nullif(c.address_line1,''),nullif(c.address_line2,'')),'city',c.city,'state',c.state,'zip',c.zip,'phone',c.phone);
  end if;
  if coalesce(o.ship_to_name,o.ship_to_address,'')<>'' then
    v_ship := jsonb_build_object('name',o.ship_to_name,'attn',o.ship_to_attn,'address',o.ship_to_address,'city',o.ship_to_city,'state',o.ship_to_state,'zip',o.ship_to_zip,'phone',o.ship_to_phone);
  else
    select * into s from customers where id=o.ship_to_customer_id;
    if s.id is not null then
      v_ship := jsonb_build_object('name',s.name,'attn',s.contact,'address',concat_ws(', ',nullif(s.address_line1,''),nullif(s.address_line2,'')),'city',s.city,'state',s.state,'zip',s.zip,'phone',s.phone);
    elsif coalesce(new.destination,'')<>'' and new.destination is distinct from c.name then
      v_ship := jsonb_build_object('name',new.destination);
    else v_ship := v_sold; end if;
  end if;
  select * into f from fabricators where id=new.fabricator_id;
  if f.id is not null then
    v_to := jsonb_build_object('name',f.name,'attn',f.contact,'address',f.address,'city',f.city,'state',f.state,'zip',f.zip,'phone',f.phone);
  end if;
  new.addresses := jsonb_build_object('sold_to',v_sold,'ship_to',v_ship,'deliver_to',v_to);
  return new;
end $function$;
revoke execute on function public.lp_freeze_addresses() from public, anon, authenticated;
drop trigger if exists lp_freeze_addresses on public.license_plates;   -- runs after lp_auto_status (triggers fire in name order)
create trigger lp_freeze_addresses before insert or update of status, addresses on public.license_plates
  for each row execute function public.lp_freeze_addresses();

-- Addresses for the painting fabricators, from Jerry (2026-12-30). Only fills blanks.
-- McCutchen: Jerry gave ZIP 95709; San Joaquin County's record for 123 W Sonora St says 95203.
update public.fabricators f set address=v.address, city=v.city, state='CA', zip=v.zip
from (values ('FAB-STEEL-STRUCTURES','28777 Avenue 15 1/2','Madera','93638'),
             ('FAB-JOHANSING','849 Jackson St.','Benicia','94510'),
             ('FAB-MCCUTCHEN','123 West Sonora St','Stockton','95203')) v(id,address,city,zip)
where f.id=v.id and f.address is null;

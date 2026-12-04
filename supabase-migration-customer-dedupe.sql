-- 2026-12-03: Prevent duplicate customer records; Ship To becomes its own customer record.
-- Applied to project mwvxbxbxwwmekdfwmfao via migration customer_dedupe.
--
-- A customer is identified by its NAME KEY + 5-digit ZIP:
--   name key = lower case, letters/digits only, without Inc / LLC / Co / Corp / Company / Ltd / The.
--   "Power Transmission Services, Inc." and "POWER TRANSMISSION SERVICES" (same ZIP) are the same customer.
--   The same company at a different ZIP (another site) is a separate customer.

create or replace function customer_name_key(n text) returns text
language sql immutable as $$
  select regexp_replace(
           regexp_replace(lower(coalesce(n,'')), '[^a-z0-9]+', ' ', 'g'),
           '\m(inc|llc|co|corp|corporation|company|ltd|the)\M', '', 'g')
$$;
create or replace function customer_key_compact(n text) returns text
language sql immutable as $$ select replace(customer_name_key(n), ' ', '') $$;
create or replace function zip5(z text) returns text
language sql immutable as $$ select left(regexp_replace(coalesce(z,''), '[^0-9]', '', 'g'), 5) $$;

alter table customers add column if not exists name_key text generated always as (customer_key_compact(name)) stored;
alter table customers add column if not exists zip_key  text generated always as (zip5(zip)) stored;
create index if not exists customers_name_key_idx on customers(name_key);

-- Orders: the Ship To is a customer record too. ship_to_* text columns stay as the
-- address snapshot printed on that sales order.
alter table orders add column if not exists ship_to_customer_id uuid references customers(id);

-- Find the customer with the same name key + ZIP, or create it. Blank fields on an existing
-- record are filled from the new data; filled fields are never overwritten.
create or replace function find_or_create_customer(c jsonb)
returns customers language plpgsql security invoker as $$
declare r customers;
begin
  if coalesce(trim(c->>'name'),'') = '' then raise exception 'Customer name is required'; end if;
  select * into r from customers
   where name_key = customer_key_compact(c->>'name') and zip_key = zip5(c->>'zip')
   order by created_at limit 1;
  if found then
    update customers set
      contact       = coalesce(nullif(contact,''),       nullif(c->>'contact','')),
      phone         = coalesce(nullif(phone,''),         nullif(c->>'phone','')),
      email         = coalesce(nullif(email,''),         nullif(c->>'email','')),
      address_line1 = coalesce(nullif(address_line1,''), nullif(c->>'address_line1','')),
      address_line2 = coalesce(nullif(address_line2,''), nullif(c->>'address_line2','')),
      city          = coalesce(nullif(city,''),          nullif(c->>'city','')),
      state         = coalesce(nullif(state,''),         nullif(c->>'state','')),
      zip           = coalesce(nullif(zip,''),           nullif(c->>'zip',''))
    where id = r.id returning * into r;
    return r;
  end if;
  begin
    insert into customers(name, contact, phone, email, address_line1, address_line2, city, state, zip)
    values (trim(c->>'name'), nullif(c->>'contact',''), nullif(c->>'phone',''), nullif(c->>'email',''),
            nullif(c->>'address_line1',''), nullif(c->>'address_line2',''), nullif(c->>'city',''), nullif(c->>'state',''), nullif(c->>'zip',''))
    returning * into r;
  exception when unique_violation then   -- someone created it a moment ago
    select * into r from customers where name_key = customer_key_compact(c->>'name') and zip_key = zip5(c->>'zip') limit 1;
  end;
  return r;
end $$;
grant execute on function find_or_create_customer(jsonb) to authenticated;

-- Database-level guarantee. Applied 2026-12-03 as migration customers_name_zip_unique,
-- after deleting the unused duplicate "Test1" (same name key + ZIP as "Test 1").
create unique index if not exists customers_name_zip_uniq on customers(name_key, zip_key);

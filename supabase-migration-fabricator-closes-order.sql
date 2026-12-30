-- When a fabricator marks a license plate Shipped from their own screen, close its order the same way the
-- app does for TGO staff: every plate on the order is Shipped/Delivered (Cancelled ones don't count, but at
-- least one must have shipped). When the fabricator undoes Shipped, a Closed order reopens.
-- Same rule as syncOrderClosed() in src/App.jsx. Safe to run again.
create or replace function public.fab_set_status(p_lp text, p_status text)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_cur text; v_order text; v_ostatus text; v_all_out boolean;
  v_email text:=coalesce(auth.jwt()->>'email','fabricator');
begin
  if not public.fab_owns_lp(p_lp) then return false; end if;
  select status, order_id into v_cur, v_order from license_plates where id=p_lp for update;
  if p_status='Shipped' and v_cur in ('Sent to Fabricator','Received','Received with issues') then null;
  elsif p_status='Sent to Fabricator' and v_cur='Shipped' then null;   -- undo; the trigger restores Received if all checked
  else return false; end if;
  update license_plates set status=p_status where id=p_lp;
  insert into audit_log(user_id,user_email,action,entity_type,entity_id,details)
    values (auth.uid(),v_email,'lp_status','license_plate',p_lp,jsonb_build_object('from',v_cur,'to',p_status,'by','fabricator'));

  if v_order is not null then
    select coalesce(status,'Open') into v_ostatus from orders where id=v_order for update;
    select coalesce(bool_and(status in ('Shipped','Delivered','Cancelled')),false)
           and coalesce(bool_or(status in ('Shipped','Delivered')),false)
      into v_all_out from license_plates where order_id=v_order;
    if v_ostatus='Open' and v_all_out then
      update orders set status='Closed' where id=v_order;
      insert into audit_log(user_id,user_email,action,entity_type,entity_id,details)
        values (auth.uid(),v_email,'order_edit','order',v_order,
                jsonb_build_object('status','Closed','auto','all license plates shipped','license_plate',p_lp,'by','fabricator'));
    elsif v_ostatus='Closed' and p_status<>'Shipped' and not v_all_out then
      update orders set status='Open' where id=v_order;
      insert into audit_log(user_id,user_email,action,entity_type,entity_id,details)
        values (auth.uid(),v_email,'order_edit','order',v_order,
                jsonb_build_object('status','Open','auto','license plate moved back from shipped','license_plate',p_lp,'by','fabricator'));
    end if;
  end if;
  return true;
end $function$;

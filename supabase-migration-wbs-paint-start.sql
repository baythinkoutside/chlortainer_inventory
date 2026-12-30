-- Paint start from the WBS Schedule task "Hydro certs from manufacturer".
-- hydro_date: when the WBS says hydro certs are done. paint_source: where the paint date came from (null = typed by hand).
-- set_paint_from_wbs() is run by the approval step of the JCL / WBS sync, never by the app's users.
-- Safe to run again.
alter table public.order_lines add column if not exists hydro_date date, add column if not exists paint_source text;

-- p_expected is the paint date shown in the approved report. If it has changed since, nothing is written.
create or replace function public.set_paint_from_wbs(p_po text, p_hydro_done date, p_wbs_saved date, p_expected date default null)
returns jsonb language plpgsql set search_path to 'public' as $function$
declare v_ids text[]; v_order text; v_paint date; n int; v_src text;
begin
  if p_hydro_done is null or p_wbs_saved is null then raise exception 'Hydro date and WBS saved date are required'; end if;
  if coalesce(regexp_replace(upper(p_po),'[^A-Z0-9]','','g'),'')='' then raise exception 'Customer PO is required'; end if;
  select array_agg(o.id) into v_ids from orders o
   where o.status='Open' and coalesce(o.order_type,'manufacturing')='manufacturing'
     and regexp_replace(upper(o.po_number),'[^A-Z0-9]','','g')=regexp_replace(upper(p_po),'[^A-Z0-9]','','g')
     and exists(select 1 from order_lines l where l.order_id=o.id and l.status not in ('Shipped','Cancelled'));
  if v_ids is null then raise exception 'No open order with vessels has customer PO %. Upload its Job Control List first.',p_po; end if;
  if array_length(v_ids,1)>1 then raise exception 'More than one open order has customer PO %: %',p_po,array_to_string(v_ids,', '); end if;
  v_order:=v_ids[1];
  v_paint:=p_hydro_done+1;
  while extract(isodow from v_paint)>5 loop v_paint:=v_paint+1; end loop;   -- next workday after hydro certs
  if exists(select 1 from order_lines l where l.order_id=v_order and l.status not in ('Shipped','Cancelled') and l.paint_start_date is distinct from p_expected) then
    raise exception 'The paint date on % is no longer %. Run the check again.',v_order,coalesce(p_expected::text,'blank');
  end if;
  v_src:='WBS saved '||to_char(p_wbs_saved,'FMMM/FMDD/YY');
  update order_lines set paint_start_date=v_paint,hydro_date=p_hydro_done,paint_source=v_src where order_id=v_order and status not in ('Shipped','Cancelled');
  get diagnostics n=row_count;
  insert into audit_log(user_email,action,entity_type,entity_id,details) values('jb@scmsvc.com','paint_from_wbs','order',v_order,
    jsonb_build_object('before',p_expected,'paint_start_date',v_paint,'hydro_certs_done',p_hydro_done,'source',v_src,'vessels',n,'via','JCL / WBS sync, approved by Jerry'));
  return jsonb_build_object('order',v_order,'paint_start_date',v_paint,'vessels',n,'source',v_src);
end $function$;
revoke execute on function public.set_paint_from_wbs(text,date,date,date) from public, anon, authenticated;

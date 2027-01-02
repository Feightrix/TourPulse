-- Admin-only bulk selection and atomic reassignment; no changes to desktop logging.
begin;

create or replace function tp_reservation_private.select_matching_v1(
  p_site_key text,p_start date,p_end date,p_employee_id text,p_search text
)
returns jsonb language plpgsql stable security definer set search_path=''
as $$
declare
  v_result jsonb;
  v_emp text:=nullif(trim(p_employee_id),'');
  v_search text:=nullif(trim(p_search),'');
begin
  if not exists(select 1 from tp_reservation_private.sites_v1() s where s.site_key=p_site_key)
    then raise exception 'You do not have management access to this site.' using errcode='42501';end if;
  if p_start is null or p_end is null or p_end<p_start or p_end-p_start>366
    then raise exception 'Choose a valid date range of no more than 367 days.' using errcode='22023';end if;
  if (v_emp is not null and v_emp !~ '^[0-9]{6}$') or (v_search is not null and v_search !~ '^[0-9]{1,7}$')
    then raise exception 'Invalid reservation filter.' using errcode='22023';end if;
  with matched as materialized (
    select e.id,e.revision,e.employee_id,e.reservation_number
    from tp_reservation_private.entries e
    where e.site_key=p_site_key and e.removed_at is null
      and e.logged_at>=p_start::timestamp at time zone 'America/New_York'
      and e.logged_at<(p_end+1)::timestamp at time zone 'America/New_York'
      and (v_emp is null or e.employee_id=v_emp)
      and (v_search is null or e.reservation_number like v_search||'%')
    order by e.id limit 10001
  )
  select jsonb_build_object('site_key',p_site_key,'count',count(*)::int,
     'entries',coalesce(jsonb_agg(to_jsonb(m) order by m.id),'[]'::jsonb))
    into v_result from matched m;
  if (v_result->>'count')::int>10000
    then raise exception 'Select a shorter date range or a marketer; at most 10,000 reservations can be selected at once.' using errcode='22023';end if;
  return v_result;
end;
$$;

create or replace function tp_reservation_private.bulk_reassign_v1(
  p_site_key text,p_entries jsonb,p_employee_id text
)
returns jsonb language plpgsql volatile security definer set search_path=''
as $$
declare
  v_actor uuid:=auth.uid();
  v_target record;
  v_count integer;
  v_locked integer;
  v_changed integer;
  v_ids uuid[];
begin
  if not exists(select 1 from tp_reservation_private.sites_v1() s where s.site_key=p_site_key)
    then raise exception 'You do not have management access to this site.' using errcode='42501';end if;
  if jsonb_typeof(p_entries) is distinct from 'array'
    then raise exception 'Select reservations to reassign.' using errcode='22023';end if;
  v_count:=jsonb_array_length(p_entries);
  if v_count<1 or v_count>10000
    then raise exception 'Select between 1 and 10,000 reservations.' using errcode='22023';end if;
  if exists(select 1 from jsonb_array_elements(p_entries) j
      where jsonb_typeof(j) is distinct from 'object'
        or jsonb_typeof(j->'id') is distinct from 'string'
        or jsonb_typeof(j->'revision') is distinct from 'number'
        or (j->>'id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        or (j->>'revision') !~ '^[0-9]{1,10}$')
    then raise exception 'Invalid reservation selection.' using errcode='22023';end if;
  if (select count(distinct r.id) from jsonb_to_recordset(p_entries) r(id uuid,revision int))<>v_count
    then raise exception 'Duplicate reservation selection.' using errcode='22023';end if;
  select r.* into v_target from tp_reservation_private.reassignment_roster_v1() r
    where r.employee_id=p_employee_id;
  if not found then raise exception 'Select an active Reservation Tracker marketer.' using errcode='22023';end if;

  -- Lock and validate every selected row before changing any. A stale, removed,
  -- nonexistent or wrong-site row rejects the entire batch, never a partial edit.
  select count(*)::int,array_agg(q.id order by q.id) into v_locked,v_ids
  from (
    select e.id from tp_reservation_private.entries e
    join jsonb_to_recordset(p_entries) r(id uuid,revision int) on r.id=e.id and r.revision=e.revision
    where e.site_key=p_site_key and e.removed_at is null
    order by e.id for update of e
  ) q;
  if v_locked<>v_count
    then raise exception 'One or more selected reservations changed or were removed. No reservations were reassigned. Refresh and select them again.' using errcode='40001';end if;

  insert into tp_reservation_private.management_audit
    (entry_id,actor_id,action,old_employee_id,old_marketer_name,new_employee_id,new_marketer_name)
  select e.id,v_actor,'reassign',e.employee_id,e.marketer_name,v_target.employee_id,v_target.marketer_name
  from tp_reservation_private.entries e
  where e.id=any(v_ids) and e.employee_id<>v_target.employee_id;

  update tp_reservation_private.entries e
    set employee_id=v_target.employee_id,marketer_name=v_target.marketer_name,revision=e.revision+1
  where e.id=any(v_ids) and e.employee_id<>v_target.employee_id;
  get diagnostics v_changed=row_count;
  return jsonb_build_object('ok',true,'count',v_changed,'unchanged',v_count-v_changed,'selected',v_count);
end;
$$;

revoke all on function tp_reservation_private.select_matching_v1(text,date,date,text,text) from public,anon,authenticated;
revoke all on function tp_reservation_private.bulk_reassign_v1(text,jsonb,text) from public,anon,authenticated;
grant execute on function tp_reservation_private.select_matching_v1(text,date,date,text,text) to authenticated;
grant execute on function tp_reservation_private.bulk_reassign_v1(text,jsonb,text) to authenticated;

create or replace function public.tp_select_reservation_tracker_v1(
  p_site_key text,p_start date,p_end date,p_employee_id text default null,p_search text default null
)
returns jsonb language sql stable security invoker set search_path=''
as $$ select tp_reservation_private.select_matching_v1(p_site_key,p_start,p_end,p_employee_id,p_search) $$;
create or replace function public.tp_bulk_reassign_reservation_tracker_v1(
  p_site_key text,p_entries jsonb,p_employee_id text
)
returns jsonb language sql volatile security invoker set search_path=''
as $$ select tp_reservation_private.bulk_reassign_v1(p_site_key,p_entries,p_employee_id) $$;
revoke all on function public.tp_select_reservation_tracker_v1(text,date,date,text,text) from public,anon,authenticated;
revoke all on function public.tp_bulk_reassign_reservation_tracker_v1(text,jsonb,text) from public,anon,authenticated;
grant execute on function public.tp_select_reservation_tracker_v1(text,date,date,text,text) to authenticated;
grant execute on function public.tp_bulk_reassign_reservation_tracker_v1(text,jsonb,text) to authenticated;

notify pgrst,'reload schema';
commit;

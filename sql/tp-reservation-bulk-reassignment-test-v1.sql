-- All synthetic reservations and audit changes roll back.
begin;
do $test$
declare
  manager record; marketer record; target record;
  v_site text; v_other text; v_date date:='2099-09-17'; v_digits int;
  v_emp text; v_selection jsonb; v_entries jsonb; v_result jsonb; v_bad jsonb; v_id uuid; v_first uuid;
  v_other_id uuid; v_old uuid; v_test_count int:=123; v_number text;
begin
  if has_function_privilege('anon','public.tp_bulk_reassign_reservation_tracker_v1(text,jsonb,text)','execute')
    or has_function_privilege('anon','public.tp_select_reservation_tracker_v1(text,date,date,text,text)','execute')
    then raise exception 'Anonymous management granted';end if;
  select u.id,u.email,s.id sid,m.assigned_site into strict manager
    from tp_reservation_private.members m join public.tp_user_roles r on r.user_id=m.user_id
    join auth.users u on u.id=m.user_id join auth.sessions s on s.user_id=u.id
    where m.active and coalesce(r.is_active,true) and r.is_manager
      and not exists(select 1 from public.tp_admins a where a.emp=split_part(u.email,'@',1))
      and not exists(select 1 from tp_reservation_private.members m2 where m2.user_id=m.user_id and m2.assigned_site<>m.assigned_site and m2.active)
      and (s.not_after is null or s.not_after>now()) limit 1;
  select u.id,u.email,s.id sid into strict marketer
    from tp_reservation_private.members m join public.tp_user_roles r on r.user_id=m.user_id
    join auth.users u on u.id=m.user_id join auth.sessions s on s.user_id=u.id
    where m.active and coalesce(r.is_active,true) and not coalesce(r.is_manager,false)
      and not exists(select 1 from public.tp_admins a where a.emp=split_part(u.email,'@',1))
      and (s.not_after is null or s.not_after>now()) limit 1;
  v_site:=manager.assigned_site;
  v_other:=case when v_site='south-beach' then 'myrtle-beach-oceanfront' else 'south-beach' end;
  v_digits:=case when v_site='south-beach' then 7 else 6 end; v_emp:=split_part(marketer.email,'@',1);
  select r.* into strict target from tp_reservation_private.reassignment_roster_v1() r where r.employee_id<>v_emp limit 1;
  insert into tp_reservation_private.entries(request_id,user_id,employee_id,marketer_name,site_key,reservation_number,logged_at)
    select gen_random_uuid(),marketer.id,v_emp,'Synthetic bulk test',v_site,lpad(i::text,v_digits,'0'),(v_date::timestamp+interval '23 hours 59 minutes') at time zone 'America/New_York'
    from generate_series(21000,23000) i
    where not exists(select 1 from tp_reservation_private.entries e where e.site_key=v_site and e.reservation_number=lpad(i::text,v_digits,'0') and e.removed_at is null)
    limit v_test_count;
  select lpad(i::text,case when v_other='south-beach' then 7 else 6 end,'0') into v_number from generate_series(24000,25000) i where not exists(
    select 1 from tp_reservation_private.entries e where e.site_key=v_other and e.reservation_number=lpad(i::text,case when v_other='south-beach' then 7 else 6 end,'0') and e.removed_at is null) limit 1;
  insert into tp_reservation_private.entries(request_id,user_id,employee_id,marketer_name,site_key,reservation_number,logged_at)
    values(gen_random_uuid(),marketer.id,v_emp,'Synthetic bulk test',v_other,v_number,v_date::timestamp at time zone 'America/New_York') returning id into v_other_id;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',marketer.id,'email',marketer.email,'session_id',marketer.sid,'role','authenticated')::text,true);
  execute 'set local role authenticated';
  begin
    perform public.tp_select_reservation_tracker_v1(v_site,v_date,v_date);
    raise exception 'Marketer selection incorrectly allowed';
  exception when insufficient_privilege then null;end;
  begin
    perform public.tp_bulk_reassign_reservation_tracker_v1(v_site,'[]'::jsonb,target.employee_id);
    raise exception 'Marketer bulk edit incorrectly allowed';
  exception when insufficient_privilege then null;end;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',manager.id,'email',manager.email,'session_id',manager.sid,'role','authenticated')::text,true);
  begin
    perform public.tp_select_reservation_tracker_v1(v_other,v_date,v_date);
    raise exception 'Cross-site selection incorrectly allowed';
  exception when insufficient_privilege then null;end;
  v_selection:=public.tp_select_reservation_tracker_v1(v_site,v_date,v_date,v_emp,null);
  if (v_selection->>'count')::int<>v_test_count then raise exception 'Selection was not complete';end if;
  if public.tp_select_reservation_tracker_v1(v_site,v_date+1,v_date+1)->>'count'<>'0' then raise exception 'ET boundary failed';end if;
  if public.tp_select_reservation_tracker_v1(v_site,v_date,v_date,target.employee_id,null)->>'count'<>'0' then raise exception 'Marketer filter failed';end if;
  if public.tp_select_reservation_tracker_v1(v_site,v_date,v_date,v_emp,v_selection->'entries'->0->>'reservation_number')->>'count'<>'1' then raise exception 'Reservation filter failed';end if;
  select jsonb_agg(jsonb_build_object('id',e->>'id','revision',e->'revision')) into v_entries from jsonb_array_elements(v_selection->'entries') e;
  v_first:=(v_entries->0->>'id')::uuid;
  v_bad:=jsonb_set(v_entries,'{0,revision}','99'::jsonb);
  begin
    perform public.tp_bulk_reassign_reservation_tracker_v1(v_site,v_bad,target.employee_id);
    raise exception 'Stale batch incorrectly allowed';
  exception when serialization_failure then null;end;
  v_bad:=v_entries||jsonb_build_array(jsonb_build_object('id',v_other_id,'revision',0));
  begin
    perform public.tp_bulk_reassign_reservation_tracker_v1(v_site,v_bad,target.employee_id);
    raise exception 'Cross-site row incorrectly allowed';
  exception when serialization_failure then null;end;
  if public.tp_select_reservation_tracker_v1(v_site,v_date,v_date,v_emp,null)->>'count'<>v_test_count::text then raise exception 'Partial update on rejected batch';end if;
  v_result:=public.tp_bulk_reassign_reservation_tracker_v1(v_site,v_entries,target.employee_id);
  if v_result->>'count'<>v_test_count::text or v_result->>'unchanged'<>'0' then raise exception 'Bulk reassign count failed';end if;
  v_result:=public.tp_export_reservation_tracker_v1(v_site,v_date,v_date);
  if v_result->>'total'<>v_test_count::text or exists(select 1 from jsonb_array_elements(v_result->'entries') e where e->>'employee_id'<>target.employee_id)
    then raise exception 'Export did not reflect bulk reassignment';end if;
  v_selection:=public.tp_select_reservation_tracker_v1(v_site,v_date,v_date,target.employee_id,null);
  select jsonb_agg(jsonb_build_object('id',e->>'id','revision',e->'revision')) into v_entries from jsonb_array_elements(v_selection->'entries') e;
  v_result:=public.tp_bulk_reassign_reservation_tracker_v1(v_site,v_entries,target.employee_id);
  if v_result->>'count'<>'0' or v_result->>'unchanged'<>v_test_count::text then raise exception 'Idempotent already-assigned rows failed';end if;
  execute 'reset role';
  if (select count(*) from tp_reservation_private.management_audit a where a.entry_id in (select (e->>'id')::uuid from jsonb_array_elements(v_entries) e))<>v_test_count
    then raise exception 'Audit count incorrect';end if;
  if exists(select 1 from tp_reservation_private.entries e where e.id in (select (j->>'id')::uuid from jsonb_array_elements(v_entries) j) and (e.user_id<>marketer.id or e.revision<>1 or (e.logged_at at time zone 'America/New_York')::date<>v_date))
    then raise exception 'Original submitter/date or revision changed incorrectly';end if;
end;
$test$;
rollback;
select 'passed: 123-row selection beyond page, date/marketer/search filters, manager scope, atomic stale/cross-site rejection, audit, no-op rows, export attribution, original submitter/date, rollback' as result;

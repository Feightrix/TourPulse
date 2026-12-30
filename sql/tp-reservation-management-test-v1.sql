-- Synthetic records only; all changes, including audit rows, are rolled back.
begin;
do $test$
declare
  manager record; marketer record; target record;
  v_site text; v_other text; v_date date:='2099-08-19'; v_digits int;
  v_id uuid; v_id2 uuid; v_id3 uuid; v_req uuid:=gen_random_uuid();
  v_number text; v_number2 text; v_number3 text; v_emp text;
  v_preview jsonb; v_result jsonb; v_log jsonb;
begin
  if has_function_privilege('anon','public.tp_manage_reservation_tracker_v1(text,text,uuid,integer,text,date,date,text)','execute')
    or has_table_privilege('authenticated','tp_reservation_private.management_audit','SELECT')
    or has_table_privilege('authenticated','tp_reservation_private.entries','UPDATE')
    then raise exception 'Management privilege leak';end if;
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
  select n[1],n[2],n[3] into v_number,v_number2,v_number3 from (
    select array_agg(res) n from (select lpad(i::text,v_digits,'0') res from generate_series(10000,12000) i
      where not exists(select 1 from tp_reservation_private.entries e where e.site_key=v_site and e.reservation_number=lpad(i::text,v_digits,'0')) limit 3) a
  ) z;
  if v_number3 is null then raise exception 'Could not allocate test reservation values';end if;
  insert into tp_reservation_private.entries(request_id,user_id,employee_id,marketer_name,site_key,reservation_number,logged_at)
    values(v_req,marketer.id,v_emp,'Synthetic management test',v_site,v_number,v_date::timestamp at time zone 'America/New_York') returning id into v_id;
  insert into tp_reservation_private.entries(request_id,user_id,employee_id,marketer_name,site_key,reservation_number,logged_at)
    values(gen_random_uuid(),marketer.id,v_emp,'Synthetic management test',v_site,v_number2,v_date::timestamp at time zone 'America/New_York') returning id into v_id2;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',marketer.id,'email',marketer.email,'session_id',marketer.sid,'role','authenticated')::text,true);
  execute 'set local role authenticated';
  begin
    perform public.tp_manage_reservation_tracker_v1(v_site,'remove',v_id,0);
    raise exception 'Marketer remove incorrectly allowed';
  exception when insufficient_privilege then null;end;
  begin
    perform public.tp_manage_reservation_tracker_v1(v_site,'roster');
    raise exception 'Marketer roster incorrectly allowed';
  exception when insufficient_privilege then null;end;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',manager.id,'email',manager.email,'session_id',manager.sid,'role','authenticated')::text,true);
  begin
    perform public.tp_manage_reservation_tracker_v1(v_other,'preview_clear',p_start=>v_date,p_end=>v_date);
    raise exception 'Cross-site clear incorrectly allowed';
  exception when insufficient_privilege then null;end;
  v_result:=public.tp_manage_reservation_tracker_v1(v_site,'roster');
  if not exists(select 1 from jsonb_array_elements(v_result->'marketers') r where r->>'employee_id'=target.employee_id)
    then raise exception 'Active reassignment target missing';end if;
  v_result:=public.tp_manage_reservation_tracker_v1(v_site,'reassign',v_id,0,target.employee_id);
  if v_result->>'ok'<>'true' then raise exception 'Reassignment failed';end if;
  v_result:=public.tp_export_reservation_tracker_v1(v_site,v_date,v_date);
  if not exists(select 1 from jsonb_array_elements(v_result->'entries') e where e->>'reservation_number'=v_number and e->>'employee_id'=target.employee_id)
    then raise exception 'Export did not reflect reassignment';end if;
  begin
    perform public.tp_manage_reservation_tracker_v1(v_site,'remove',v_id,0);
    raise exception 'Stale revision incorrectly allowed';
  exception when serialization_failure then null;end;
  v_result:=public.tp_manage_reservation_tracker_v1(v_site,'remove',v_id,1);
  if v_result->>'count'<>'1' then raise exception 'Removal failed';end if;
  v_result:=public.tp_export_reservation_tracker_v1(v_site,v_date,v_date);
  if v_result->>'total'<>'1' then raise exception 'Removed record still in export';end if;
  v_preview:=public.tp_manage_reservation_tracker_v1(v_site,'preview_clear',p_start=>v_date,p_end=>v_date);
  if v_preview->>'count'<>'1' then raise exception 'Unexpected clear preview';end if;
  execute 'reset role';
  insert into tp_reservation_private.entries(request_id,user_id,employee_id,marketer_name,site_key,reservation_number,logged_at)
    values(gen_random_uuid(),marketer.id,v_emp,'Synthetic management test',v_site,v_number3,v_date::timestamp at time zone 'America/New_York') returning id into v_id3;
  execute 'set local role authenticated';
  begin
    perform public.tp_manage_reservation_tracker_v1(v_site,'clear',p_start=>v_date,p_end=>v_date,p_token=>v_preview->>'token');
    raise exception 'Changed clear snapshot incorrectly accepted';
  exception when serialization_failure then null;end;
  v_preview:=public.tp_manage_reservation_tracker_v1(v_site,'preview_clear',p_start=>v_date,p_end=>v_date);
  if v_preview->>'count'<>'2' then raise exception 'Updated clear preview incorrect';end if;
  v_result:=public.tp_manage_reservation_tracker_v1(v_site,'clear',p_start=>v_date,p_end=>v_date,p_token=>v_preview->>'token');
  if v_result->>'count'<>'2' then raise exception 'Clear count incorrect';end if;
  v_result:=public.tp_get_reservation_tracker_dashboard_v1(v_site,v_date,v_date);
  if v_result->>'total'<>'0' or v_result->>'active_marketers'<>'0' then raise exception 'Cleared rows still in dashboard';end if;
  if public.tp_export_reservation_tracker_v1(v_site,v_date,v_date)->>'total'<>'0' then raise exception 'Cleared rows still in export';end if;
  execute 'reset role';
  if (select count(*) from tp_reservation_private.management_audit a where a.entry_id in (v_id,v_id2,v_id3))<>4
    then raise exception 'Audit rows incomplete';end if;
  if (select e.user_id from tp_reservation_private.entries e where e.id=v_id)<>marketer.id then raise exception 'Original submitter overwritten';end if;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',marketer.id,'email',marketer.email,'session_id',marketer.sid,'role','authenticated')::text,true);
  execute 'set local role authenticated';
  v_log:=public.tp_log_reservation_v1(v_site,v_number,v_req);
  if v_log->>'duplicate'<>'true' then raise exception 'Old archived request not treated as duplicate';end if;
  v_log:=public.tp_log_reservation_v1(v_site,v_number,gen_random_uuid());
  if v_log->>'ok'<>'true' or v_log->>'duplicate'<>'false' then raise exception 'Fresh submission after removal failed';end if;
  execute 'reset role';
end;
$test$;
rollback;
select 'passed: scope, roster, reassignment, immutable submitter, stale revision, removal, clear preview/snapshot, export/totals, audit, desktop resubmission, rollback' as result;

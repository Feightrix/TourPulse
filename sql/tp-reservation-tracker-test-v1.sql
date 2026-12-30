-- Run with an administrative database connection. Every test entry is rolled back.
begin;
do $test$
declare
  marketer record;
  second_marketer record;
  manager record;
  admin_user record;
  first_result jsonb;
  retry_result jsonb;
  duplicate_result jsonb;
  report jsonb;
  v_req uuid := gen_random_uuid();
  v_today date := (now() at time zone 'America/New_York')::date;
  v_mbo text := '000000';
  v_sbr text := '0000000';
  v_manager_site text;
  v_other_site text;
  v_manager_reservation text;
begin
  if has_table_privilege('authenticated','tp_reservation_private.entries','SELECT,INSERT,UPDATE,DELETE')
    or has_table_privilege('anon','tp_reservation_private.entries','SELECT,INSERT,UPDATE,DELETE')
    or has_function_privilege('anon','public.tp_log_reservation_v1(text,text,uuid)','EXECUTE')
    or has_function_privilege('anon','public.tp_get_reservation_tracker_dashboard_v1(text,date,date,text,text,integer,integer)','EXECUTE')
  then raise exception 'Unauthorized direct access grant'; end if;
  if not has_function_privilege('authenticated','public.tp_log_reservation_v1(text,text,uuid)','EXECUTE') then
    raise exception 'Authenticated RPC grant missing'; end if;

  select u.id,u.email,s.id as sid into strict marketer from tp_reservation_private.members m
    join public.tp_user_roles r on r.user_id=m.user_id
    join auth.users u on u.id=m.user_id join auth.sessions s on s.user_id=u.id
    where m.active and coalesce(r.is_active,true) and not coalesce(r.is_manager,false)
      and (s.not_after is null or s.not_after>now()) limit 1;
  select u.id,u.email,s.id as sid into strict second_marketer from tp_reservation_private.members m
    join public.tp_user_roles r on r.user_id=m.user_id
    join auth.users u on u.id=m.user_id join auth.sessions s on s.user_id=u.id
    where u.id<>marketer.id and m.active and coalesce(r.is_active,true) and not coalesce(r.is_manager,false)
      and (s.not_after is null or s.not_after>now()) limit 1;
  select u.id,u.email,s.id as sid,m.assigned_site into strict manager from tp_reservation_private.members m
    join public.tp_user_roles r on r.user_id=m.user_id
    join auth.users u on u.id=m.user_id join auth.sessions s on s.user_id=u.id
    where m.active and coalesce(r.is_active,true) and r.is_manager
      and not exists(select from public.tp_admins a where a.emp=split_part(u.email,'@',1))
      and not exists(select from tp_reservation_private.members m2 where m2.user_id=m.user_id and m2.assigned_site<>m.assigned_site and m2.active)
      and (s.not_after is null or s.not_after>now()) limit 1;
  select u.id,u.email,s.id as sid into strict admin_user from public.tp_admins a
    join auth.users u on u.email=a.emp||'@f8.local' join auth.sessions s on s.user_id=u.id
    where (s.not_after is null or s.not_after>now()) limit 1;

  -- Pick unused synthetic numbers if the tracker is already in use.
  while exists(select 1 from tp_reservation_private.entries where site_key='myrtle-beach-oceanfront' and reservation_number=v_mbo) loop
    v_mbo := lpad((v_mbo::integer+1)::text,6,'0');
  end loop;
  while exists(select 1 from tp_reservation_private.entries where site_key='south-beach' and reservation_number=v_sbr) loop
    v_sbr := lpad((v_sbr::integer+1)::text,7,'0');
  end loop;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',marketer.id,'email',marketer.email,'session_id',marketer.sid,'role','authenticated')::text,true);
  execute 'set local role authenticated';
  first_result := public.tp_log_reservation_v1('myrtle-beach-oceanfront',v_mbo,v_req);
  if first_result->>'ok' is distinct from 'true' or first_result->>'duplicate' is distinct from 'false' then raise exception 'First log failed';end if;
  retry_result := public.tp_log_reservation_v1('myrtle-beach-oceanfront',v_mbo,v_req);
  if retry_result->>'id' is distinct from first_result->>'id' then raise exception 'Idempotent retry failed';end if;
  perform public.tp_log_reservation_v1('south-beach',v_sbr,gen_random_uuid());
  begin
    perform public.tp_log_reservation_v1('south-beach','123456',gen_random_uuid());
    raise exception 'Invalid SBR reservation accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.tp_get_reservation_tracker_dashboard_v1('myrtle-beach-oceanfront',v_today,v_today);
    raise exception 'Marketer dashboard should be denied';
  exception when insufficient_privilege then null; end;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',second_marketer.id,'email',second_marketer.email,'session_id',second_marketer.sid,'role','authenticated')::text,true);
  duplicate_result := public.tp_log_reservation_v1('myrtle-beach-oceanfront',v_mbo,gen_random_uuid());
  if duplicate_result->>'duplicate' is distinct from 'true' or duplicate_result ? 'id' then raise exception 'Duplicate should preserve owner and not disclose row id';end if;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',manager.id,'email',manager.email,'session_id',manager.sid,'role','authenticated')::text,true);
  v_manager_site := manager.assigned_site;
  v_other_site := case when v_manager_site='myrtle-beach-oceanfront' then 'south-beach' else 'myrtle-beach-oceanfront' end;
  v_manager_reservation := case when v_manager_site='myrtle-beach-oceanfront' then v_mbo else v_sbr end;
  report := public.tp_get_reservation_tracker_dashboard_v1(v_manager_site,v_today,v_today,null,v_manager_reservation,0,50);
  if report->>'filtered_total' is distinct from '1' or report->'entries'->0->>'employee_id' is distinct from split_part(marketer.email,'@',1) then
    raise exception 'Manager site report or attribution failed';end if;
  begin
    perform public.tp_get_reservation_tracker_dashboard_v1(v_other_site,v_today,v_today);
    raise exception 'Manager cross-site access must be denied';
  exception when insufficient_privilege then null; end;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',admin_user.id,'email',admin_user.email,'session_id',admin_user.sid,'role','authenticated')::text,true);
  if (select count(*) from public.tp_get_reservation_tracker_sites_v1())<>2 then raise exception 'Admin needs both sites';end if;
  report := public.tp_get_reservation_tracker_dashboard_v1('myrtle-beach-oceanfront',v_today,v_today,null,v_mbo,0,50);
  if report->>'filtered_total' is distinct from '1' then raise exception 'Admin report failed';end if;

  perform set_config('request.jwt.claims','{}',true);
  begin
    perform public.tp_log_reservation_v1('myrtle-beach-oceanfront',v_mbo,gen_random_uuid());
    raise exception 'Missing session must not be accepted';
  exception when insufficient_privilege then null; end;
  execute 'reset role';
end;
$test$;
rollback;
select 'passed: site validation, identity, idempotency, duplicate attribution, permissions, manager/admin dashboard and rollback' as result;

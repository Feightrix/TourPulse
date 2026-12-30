-- Transaction-only checks. All synthetic reservations are rolled back.
begin;
do $test$
declare
  manager record; marketer record;
  v_site text; v_other text; v_export jsonb;
  v_date date := '2099-07-01';
  v_digits int;
begin
  if has_function_privilege('anon','public.tp_export_reservation_tracker_v1(text,date,date)','execute')
  then raise exception 'Anonymous export access granted';end if;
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
    and (s.not_after is null or s.not_after>now()) limit 1;
  v_site:=manager.assigned_site;
  v_other:=case when v_site='south-beach' then 'myrtle-beach-oceanfront' else 'south-beach' end;
  v_digits:=case when v_site='south-beach' then 7 else 6 end;
  insert into tp_reservation_private.entries(request_id,user_id,employee_id,marketer_name,site_key,reservation_number,logged_at)
  select gen_random_uuid(),marketer.id,split_part(marketer.email,'@',1),'Synthetic export test',v_site,lpad(n::text,v_digits,'0'),
    (v_date::timestamp + interval '23 hours 59 minutes') at time zone 'America/New_York'
  from generate_series(1,2000) n where not exists(select 1 from tp_reservation_private.entries e
    where e.site_key=v_site and e.reservation_number=lpad(n::text,v_digits,'0')) limit 121;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',manager.id,'email',manager.email,'session_id',manager.sid,'role','authenticated')::text,true);
  execute 'set local role authenticated';
  v_export:=public.tp_export_reservation_tracker_v1(v_site,v_date,v_date);
  if v_export->>'total' is distinct from '121' or jsonb_array_length(v_export->'entries')<>121 or
    v_export->'entries'->0->>'employee_id' is distinct from split_part(marketer.email,'@',1) then
    raise exception 'Full-site export count or attribution failed';end if;
  if public.tp_export_reservation_tracker_v1(v_site,v_date+1,v_date+1)->>'total' is distinct from '0'
    then raise exception 'ET boundary failed';end if;
  begin
    perform public.tp_export_reservation_tracker_v1(v_other,v_date,v_date);
    raise exception 'Cross-site export incorrectly allowed';
  exception when insufficient_privilege then null;end;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',marketer.id,'email',marketer.email,'session_id',marketer.sid,'role','authenticated')::text,true);
  begin
    perform public.tp_export_reservation_tracker_v1(v_site,v_date,v_date);
    raise exception 'Marketer export incorrectly allowed';
  exception when insufficient_privilege then null;end;
  execute 'reset role';
end;
$test$;
rollback;
select 'passed: 121-row complete snapshot, ET date boundary, manager scope, attribution, anonymous denial, rollback' as result;

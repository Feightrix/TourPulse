-- All synthetic submissions, booking upgrades and manager edits roll back.
begin;
do $test$
declare
  manager record; marketer record; other_marketer record;
  v_site text; v_digits int; v_numbers text[]; v_day date:=(now() at time zone 'America/New_York')::date;
  v_result jsonb; v_req uuid:=gen_random_uuid(); v_upgrade uuid:=gen_random_uuid(); v_bookreq uuid:=gen_random_uuid();
  v_entry uuid; v_second uuid; v_legacy uuid; v_time timestamptz; v_original_user uuid; v_count int;
begin
  if has_function_privilege('anon','public.tp_log_reservation_v2(text,text,uuid,boolean,text)','execute')
    then raise exception 'Anonymous reservation submission incorrectly allowed';end if;
  select u.id,u.email,s.id sid,m.assigned_site into strict manager
    from tp_reservation_private.members m join public.tp_user_roles r on r.user_id=m.user_id
    join auth.users u on u.id=m.user_id join auth.sessions s on s.user_id=u.id
    where m.active and coalesce(r.is_active,true) and r.is_manager
      and not exists(select 1 from public.tp_admins a where a.emp=split_part(u.email,'@',1))
      and (s.not_after is null or s.not_after>now()) limit 1;
  select u.id,u.email,s.id sid into strict marketer
    from tp_reservation_private.members m join public.tp_user_roles r on r.user_id=m.user_id
    join auth.users u on u.id=m.user_id join auth.sessions s on s.user_id=u.id
    where m.active and coalesce(r.is_active,true) and not coalesce(r.is_manager,false)
      and not exists(select 1 from public.tp_admins a where a.emp=split_part(u.email,'@',1))
      and (s.not_after is null or s.not_after>now()) limit 1;
  select u.id,u.email,s.id sid into strict other_marketer
    from tp_reservation_private.members m join public.tp_user_roles r on r.user_id=m.user_id
    join auth.users u on u.id=m.user_id join auth.sessions s on s.user_id=u.id
    where m.active and coalesce(r.is_active,true) and u.id<>marketer.id
      and (s.not_after is null or s.not_after>now()) limit 1;
  v_site:=manager.assigned_site;v_digits:=case when v_site='south-beach' then 7 else 6 end;
  select array_agg(n) into v_numbers from (select lpad(i::text,v_digits,'0') n from generate_series(32000,34000) i
    where not exists(select 1 from tp_reservation_private.entries e where e.site_key=v_site and e.reservation_number=lpad(i::text,v_digits,'0')) limit 3) q;
  if cardinality(v_numbers)<>3 then raise exception 'Cannot allocate test reservations';end if;

  perform set_config('request.jwt.claims',jsonb_build_object('sub',marketer.id,'email',marketer.email,'session_id',marketer.sid,'role','authenticated')::text,true);
  execute 'set local role authenticated';
  begin
    perform public.tp_log_reservation_v2(v_site,v_numbers[1],gen_random_uuid(),true,null);
    raise exception 'Booked without TID was allowed';
  exception when invalid_parameter_value then null;end;
  begin
    perform public.tp_log_reservation_v2(v_site,v_numbers[1],gen_random_uuid(),false,'000456');
    raise exception 'Unbooked with TID was allowed';
  exception when invalid_parameter_value then null;end;
  v_result:=public.tp_log_reservation_v2(v_site,v_numbers[1],v_req,false,null);
  if v_result->>'ok'<>'true' or v_result->>'duplicate'<>'false' then raise exception 'Unbooked submission failed';end if;
  v_result:=public.tp_log_reservation_v2(v_site,v_numbers[2],v_bookreq,true,'00004567');
  if v_result->>'booked_confirmed'<>'true' or v_result->>'duplicate'<>'false' then raise exception 'New booked submission failed';end if;
  v_result:=public.tp_log_reservation_v1(v_site,v_numbers[3],gen_random_uuid());
  if v_result->>'ok'<>'true' then raise exception 'Legacy app no longer works';end if;
  execute 'reset role';
  select e.id,e.logged_at,e.user_id into strict v_entry,v_time,v_original_user from tp_reservation_private.entries e where e.site_key=v_site and e.reservation_number=v_numbers[1];
  if (select booked from tp_reservation_private.entries where id=v_entry) is distinct from false then raise exception 'New unbooked status wrong';end if;
  select id into strict v_second from tp_reservation_private.entries where site_key=v_site and reservation_number=v_numbers[2];
  select id into strict v_legacy from tp_reservation_private.entries where site_key=v_site and reservation_number=v_numbers[3];
  if (select booked from tp_reservation_private.entries where id=v_legacy) is not null then raise exception 'Legacy status incorrectly marked unbooked';end if;
  execute 'set local role authenticated';
  v_result:=public.tp_log_reservation_v2(v_site,v_numbers[1],v_upgrade,true,'00001234');
  if v_result->>'booking_updated'<>'true' or v_result->>'booked_confirmed'<>'true' then raise exception 'Booking upgrade failed';end if;
  v_result:=public.tp_log_reservation_v2(v_site,v_numbers[1],v_upgrade,true,'00001234');
  if v_result->>'booked_confirmed'<>'true' or v_result->>'booking_updated'<>'false' then raise exception 'Upgrade retry failed';end if;
  begin
    perform public.tp_log_reservation_v2(v_site,v_numbers[1],gen_random_uuid(),true,'99999');
    raise exception 'Existing TID was overwritten';
  exception when invalid_parameter_value then null;end;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',other_marketer.id,'email',other_marketer.email,'session_id',other_marketer.sid,'role','authenticated')::text,true);
  v_result:=public.tp_log_reservation_v2(v_site,v_numbers[1],gen_random_uuid(),true,'000999');
  if v_result->>'duplicate'<>'true' or v_result->>'booked_confirmed'<>'false' then raise exception 'Other marketer duplicate leaked/overwrote booking';end if;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',manager.id,'email',manager.email,'session_id',manager.sid,'role','authenticated')::text,true);
  v_result:=public.tp_get_reservation_tracker_dashboard_v1(v_site,v_day,v_day,null,v_numbers[1]);
  if v_result->'entries'->0->>'tour_id'<>'00001234' or v_result->'entries'->0->>'booked'<>'true' then raise exception 'Dashboard did not reflect TID';end if;
  v_result:=public.tp_export_reservation_tracker_v1(v_site,v_day,v_day);
  if not exists(select 1 from jsonb_array_elements(v_result->'entries') e where e->>'reservation_number'=v_numbers[2] and e->>'booked'='true' and e->>'tour_id'='00004567')
    then raise exception 'Export did not reflect booking';end if;
  v_result:=public.tp_manage_reservation_tracker_v1(v_site,'reassign',v_entry,1,split_part(other_marketer.email,'@',1));
  if v_result->>'ok'<>'true' then raise exception 'Reassign booked entry failed';end if;
  execute 'reset role';
  if not exists(select 1 from tp_reservation_private.entries e where e.id=v_entry and e.booked and e.tour_id='00001234' and e.user_id=v_original_user and e.logged_at=v_time and e.revision=2)
    then raise exception 'Reassignment changed booking or original entry identity';end if;
  execute 'set local role authenticated';
  v_result:=public.tp_manage_reservation_tracker_v1(v_site,'remove',v_entry,2);
  if v_result->>'ok'<>'true' then raise exception 'Removal failed';end if;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',marketer.id,'email',marketer.email,'session_id',marketer.sid,'role','authenticated')::text,true);
  v_result:=public.tp_log_reservation_v2(v_site,v_numbers[1],v_upgrade,true,'00001234');
  if v_result->>'duplicate'<>'true' or v_result->>'booked_confirmed'<>'false' then raise exception 'Archived booking retry resurrected row';end if;
  execute 'reset role';
  if exists(select 1 from tp_reservation_private.entries where site_key=v_site and reservation_number=v_numbers[1] and removed_at is null)
    then raise exception 'Archived row unexpectedly active';end if;
end;
$test$;
rollback;
select 'passed: new booked/unbooked/legacy, validation, leading-zero TID, booking upgrade/retry, other marketer denial, dashboard/export, reassignment preservation, archive retry, rollback' as result;

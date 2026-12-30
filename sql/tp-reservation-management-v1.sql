-- Reservation-only management. Marketer application and EOD remain unchanged.
begin;
alter table tp_reservation_private.entries
  add column if not exists removed_at timestamptz,
  add column if not exists revision integer not null default 0;
-- Keep original submission/request uniqueness forever; allow a fresh submission after removal.
create unique index if not exists tp_reservation_entries_active_reservation
  on tp_reservation_private.entries(site_key,reservation_number) where removed_at is null;
alter table tp_reservation_private.entries drop constraint if exists entries_site_key_reservation_number_key;

create table if not exists tp_reservation_private.management_audit (
  id uuid primary key default gen_random_uuid(),
  entry_id uuid not null references tp_reservation_private.entries(id),
  actor_id uuid not null,
  action text not null check (action in ('reassign','remove','clear')),
  old_employee_id text not null,
  old_marketer_name text not null,
  new_employee_id text,
  new_marketer_name text,
  changed_at timestamptz not null default now()
);
alter table tp_reservation_private.management_audit enable row level security;
revoke all on table tp_reservation_private.management_audit from public,anon,authenticated;

-- Reassignment candidates are enrolled active employees from either site, since
-- the existing desktop app permits these employees to submit for both sites.
create or replace function tp_reservation_private.reassignment_roster_v1()
returns table(employee_id text,marketer_name text)
language sql stable security definer set search_path = ''
as $$
  select distinct on (split_part(lower(u.email),'@',1))
    split_part(lower(u.email),'@',1),m.display_name
  from tp_reservation_private.members m
  join auth.users u on u.id=m.user_id
  join public.tp_user_roles r on r.user_id=u.id
  where m.active and coalesce(r.is_active,true)
    and (u.banned_until is null or u.banned_until<=now())
    and lower(u.email) ~ '^[0-9]{6}@f8[.]local$'
  order by split_part(lower(u.email),'@',1),m.assigned_site,m.display_name
$$;
revoke all on function tp_reservation_private.reassignment_roster_v1() from public,anon,authenticated;

create or replace function tp_reservation_private.manage_v1(
  p_site_key text,p_action text,p_entry_id uuid,p_expected_revision integer,
  p_employee_id text,p_start date,p_end date,p_token text
)
returns jsonb language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_entry tp_reservation_private.entries%rowtype;
  v_target record;
  v_actor uuid := auth.uid();
  v_ids uuid[];
  v_count int;
  v_token text;
  v_start timestamptz;
  v_end timestamptz;
begin
  -- Exact same verified manager/admin and assigned-site scope as the dashboard.
  if not exists(select 1 from tp_reservation_private.sites_v1() s where s.site_key=p_site_key)
    then raise exception 'You do not have management access to this site.' using errcode='42501'; end if;
  if p_action='roster' then
    return jsonb_build_object('site_key',p_site_key,'marketers',
      coalesce((select jsonb_agg(to_jsonb(r) order by r.marketer_name,r.employee_id)
        from tp_reservation_private.reassignment_roster_v1() r),'[]'::jsonb));
  elsif p_action in ('preview_clear','clear') then
    if p_start is null or p_end is null or p_end<p_start or p_end-p_start>366
      then raise exception 'Choose a valid date range of no more than 367 days.' using errcode='22023'; end if;
    v_start:=p_start::timestamp at time zone 'America/New_York';
    v_end:=(p_end+1)::timestamp at time zone 'America/New_York';
    -- Preview and commit bind to the same exact set of IDs/revisions. Lock the
    -- commit snapshot; a later insertion is not part of that confirmed set.
    if p_action='clear' then
      select count(*)::int,array_agg(q.id order by q.id),
        md5(coalesce(string_agg(q.id::text||':'||q.revision::text,',' order by q.id),''))
        into v_count,v_ids,v_token
      from (select e.id,e.revision from tp_reservation_private.entries e
        where e.site_key=p_site_key and e.removed_at is null and e.logged_at>=v_start and e.logged_at<v_end
        order by e.id for update) q;
    else
      select count(*)::int,
        md5(coalesce(string_agg(e.id::text||':'||e.revision::text,',' order by e.id),''))
        into v_count,v_token
      from tp_reservation_private.entries e
      where e.site_key=p_site_key and e.removed_at is null and e.logged_at>=v_start and e.logged_at<v_end;
    end if;
    if p_action='preview_clear' then
      return jsonb_build_object('site_key',p_site_key,'start_date',p_start,'end_date',p_end,'count',v_count,'token',v_token);
    end if;
    if p_token is null or v_token is distinct from p_token
      then raise exception 'The reservation log changed. Review the new count before clearing.' using errcode='40001';end if;
    if v_count=0 then return jsonb_build_object('ok',true,'count',0);end if;
    with removed as (
      update tp_reservation_private.entries e set removed_at=now(),revision=e.revision+1
      where e.id=any(v_ids) and e.site_key=p_site_key and e.removed_at is null
      returning e.id,e.employee_id,e.marketer_name
    )
    insert into tp_reservation_private.management_audit(entry_id,actor_id,action,old_employee_id,old_marketer_name)
      select id,v_actor,'clear',employee_id,marketer_name from removed;
    get diagnostics v_count=row_count;
    return jsonb_build_object('ok',true,'count',v_count);
  elsif p_action in ('reassign','remove') then
    if p_entry_id is null or p_expected_revision is null
      then raise exception 'Select a reservation to manage.' using errcode='22023';end if;
    select * into v_entry from tp_reservation_private.entries e
      where e.id=p_entry_id and e.site_key=p_site_key and e.removed_at is null for update;
    if not found or v_entry.revision is distinct from p_expected_revision
      then raise exception 'This reservation has changed or been removed. Refresh and try again.' using errcode='40001'; end if;
    if p_action='reassign' then
      select r.* into v_target from tp_reservation_private.reassignment_roster_v1() r where r.employee_id=p_employee_id;
      if not found then raise exception 'Select an active Reservation Tracker marketer.' using errcode='22023';end if;
      if v_target.employee_id=v_entry.employee_id then
        raise exception 'This marketer already has credit for the reservation.' using errcode='22023';end if;
      -- user_id/request_id remain the original submitter's idempotency key.
      update tp_reservation_private.entries set employee_id=v_target.employee_id,
        marketer_name=v_target.marketer_name,revision=revision+1 where id=v_entry.id;
      insert into tp_reservation_private.management_audit(entry_id,actor_id,action,old_employee_id,old_marketer_name,new_employee_id,new_marketer_name)
        values(v_entry.id,v_actor,'reassign',v_entry.employee_id,v_entry.marketer_name,v_target.employee_id,v_target.marketer_name);
    else
      update tp_reservation_private.entries set removed_at=now(),revision=revision+1 where id=v_entry.id;
      insert into tp_reservation_private.management_audit(entry_id,actor_id,action,old_employee_id,old_marketer_name)
        values(v_entry.id,v_actor,'remove',v_entry.employee_id,v_entry.marketer_name);
    end if;
    return jsonb_build_object('ok',true,'count',1);
  end if;
  raise exception 'Unknown management action.' using errcode='22023';
end;
$$;

revoke all on function tp_reservation_private.manage_v1(text,text,uuid,integer,text,date,date,text) from public,anon,authenticated;
grant execute on function tp_reservation_private.manage_v1(text,text,uuid,integer,text,date,date,text) to authenticated;
create or replace function public.tp_manage_reservation_tracker_v1(
  p_site_key text,p_action text,p_entry_id uuid default null,p_expected_revision integer default null,
  p_employee_id text default null,p_start date default null,p_end date default null,p_token text default null
)
returns jsonb language sql volatile security invoker set search_path = ''
as $$select tp_reservation_private.manage_v1(p_site_key,p_action,p_entry_id,p_expected_revision,p_employee_id,p_start,p_end,p_token)$$;
revoke all on function public.tp_manage_reservation_tracker_v1(text,text,uuid,integer,text,date,date,text) from public,anon,authenticated;
grant execute on function public.tp_manage_reservation_tracker_v1(text,text,uuid,integer,text,date,date,text) to authenticated;

create or replace function tp_reservation_private.dashboard_v1(
  p_site_key text,p_start date,p_end date,p_employee_id text,p_search text,p_offset integer,p_limit integer
)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare
  v_result jsonb;
  v_start timestamptz;
  v_end timestamptz;
  v_emp text := nullif(trim(p_employee_id),'');
  v_search text := nullif(trim(p_search),'');
  v_offset int := greatest(0,coalesce(p_offset,0));
  v_limit int := least(100,greatest(1,coalesce(p_limit,50)));
begin
  if not exists(select 1 from tp_reservation_private.sites_v1() s where s.site_key=p_site_key)
  then raise exception 'You do not have access to this site.' using errcode='42501'; end if;
  if p_start is null or p_end is null or p_end<p_start or p_end-p_start>366 then
    raise exception 'Choose a valid date range of no more than 367 days.' using errcode='22023';
  end if;
  if (v_emp is not null and v_emp !~ '^[0-9]{6}$') or (v_search is not null and v_search !~ '^[0-9]{1,7}$') then
    raise exception 'Invalid filter.' using errcode='22023';
  end if;
  v_start := p_start::timestamp at time zone 'America/New_York';
  v_end := (p_end+1)::timestamp at time zone 'America/New_York';

  with period as materialized (
    select * from tp_reservation_private.entries e where e.site_key=p_site_key and e.removed_at is null
      and e.logged_at>=v_start and e.logged_at<v_end
  ), filtered as materialized (
    select * from period e where (v_emp is null or e.employee_id=v_emp)
      and (v_search is null or e.reservation_number like v_search||'%')
  ), marketers as (
    select employee_id,max(marketer_name) as marketer_name,count(*)::int as reservation_count
    from period group by employee_id
  ), rows_page as (
    select id,employee_id,marketer_name,reservation_number,logged_at,revision from filtered
      order by logged_at desc,id desc offset v_offset limit v_limit
  )
  select jsonb_build_object(
    'site_key',p_site_key,'total',(select count(*)::int from period),
    'active_marketers',(select count(*)::int from marketers),
    'filtered_total',(select count(*)::int from filtered),
    'marketers',coalesce((select jsonb_agg(to_jsonb(m) order by m.reservation_count desc,m.marketer_name,m.employee_id) from marketers m),'[]'::jsonb),
    'entries',coalesce((select jsonb_agg(to_jsonb(e) order by e.logged_at desc,e.id desc) from rows_page e),'[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$$;

create or replace function tp_reservation_private.export_v1(
  p_site_key text,p_start date,p_end date
)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare v_result jsonb;
begin
  if not exists(select 1 from tp_reservation_private.sites_v1() s where s.site_key=p_site_key)
  then raise exception 'You do not have access to this site.' using errcode='42501';end if;
  if p_start is null or p_end is null or p_end<p_start or p_end-p_start>366
  then raise exception 'Choose a valid date range of no more than 367 days.' using errcode='22023';end if;
  -- Single snapshot, with a one-record overflow sentinel. Never silently truncate.
  with records as materialized (
    select e.id,e.reservation_number,e.marketer_name,e.employee_id,
      e.site_key,e.logged_at
    from tp_reservation_private.entries e
    where e.site_key=p_site_key and e.removed_at is null
      and e.logged_at>=(p_start::timestamp at time zone 'America/New_York')
      and e.logged_at<((p_end+1)::timestamp at time zone 'America/New_York')
    order by e.logged_at,e.id
    limit 10001
  )
  select jsonb_build_object(
    'site_key',p_site_key,'start_date',p_start,'end_date',p_end,
    'total',count(*)::int,
    'entries',coalesce(jsonb_agg(jsonb_build_object(
      'reservation_number',reservation_number,
      'marketer_name',marketer_name,
      'employee_id',employee_id,
      'site_key',site_key,'logged_at',logged_at
    ) order by logged_at,id),'[]'::jsonb)
  ) into v_result from records;
  if (v_result->>'total')::integer>10000
  then raise exception 'Select a shorter date range; an export may contain at most 10,000 reservations.' using errcode='22023';end if;
  return v_result;
end;
$$;

create or replace function tp_reservation_private.log_v1(p_site_key text,p_reservation_number text,p_request_id uuid)
returns jsonb language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_user record;
  v_name text;
  v_id uuid;
  v_existing tp_reservation_private.entries%rowtype;
begin
  select * into strict v_user from tp_reservation_private.identity_v1();
  if not v_user.is_admin and not exists(
    select 1 from tp_reservation_private.members m where m.user_id=v_user.uid and m.active
  ) then raise exception 'Reservation Tracker access is not configured for this employee.' using errcode='42501'; end if;
  if p_site_key is null or p_reservation_number is null or p_request_id is null or not (
    (p_site_key='myrtle-beach-oceanfront' and p_reservation_number ~ '^[0-9]{6}$') or
    (p_site_key='south-beach' and p_reservation_number ~ '^[0-9]{7}$')
  ) then raise exception 'MBO requires six reservation digits; SBR requires seven.' using errcode='22023'; end if;

  -- An authenticated employee may choose either site. The first successful entry
  -- owns attribution; retries and repeat attempts never overwrite the marketer.
  select * into v_existing from tp_reservation_private.entries e
    where e.user_id=v_user.uid and e.request_id=p_request_id;
  if found then
    if v_existing.site_key<>p_site_key or v_existing.reservation_number<>p_reservation_number then
      raise exception 'Submission identifier already used for another reservation.' using errcode='22023';
    end if;
    return jsonb_build_object('ok',true,'duplicate',v_existing.removed_at is not null,'id',v_existing.id);
  end if;
  v_name := v_user.display_name;
  insert into tp_reservation_private.entries(request_id,user_id,employee_id,marketer_name,site_key,reservation_number)
    values(p_request_id,v_user.uid,v_user.emp,v_name,p_site_key,p_reservation_number)
    on conflict do nothing returning id into v_id;
  if v_id is not null then return jsonb_build_object('ok',true,'duplicate',false,'id',v_id); end if;
  select * into v_existing from tp_reservation_private.entries e
    where e.user_id=v_user.uid and e.request_id=p_request_id;
  if found then
    if v_existing.site_key<>p_site_key or v_existing.reservation_number<>p_reservation_number then
      raise exception 'Submission identifier already used for another reservation.' using errcode='22023';
    end if;
    return jsonb_build_object('ok',true,'duplicate',v_existing.removed_at is not null,'id',v_existing.id);
  end if;
  -- No other employee identity is returned on duplicate.
  return jsonb_build_object('ok',true,'duplicate',true);
end;
$$;
notify pgrst,'reload schema';
commit;

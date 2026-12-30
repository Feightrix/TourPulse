-- Separate TourPulse reservation tracker. No EOD submissions, events, or totals are modified.
-- The existing roster is used once to seed independent access; future tracker access
-- is maintained in tp_reservation_private.members, not in EOD.
begin;

create schema if not exists tp_reservation_private;
revoke all on schema tp_reservation_private from public, anon, authenticated;
grant usage on schema tp_reservation_private to authenticated;

create table if not exists tp_reservation_private.members (
  user_id uuid not null references auth.users(id) on delete cascade,
  assigned_site text not null check (assigned_site in ('myrtle-beach-oceanfront','south-beach')),
  display_name text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  primary key (user_id,assigned_site)
);
alter table tp_reservation_private.members enable row level security;
revoke all on table tp_reservation_private.members from public, anon, authenticated;

insert into tp_reservation_private.members(user_id,assigned_site,display_name)
select m.user_id,m.site_key,coalesce(nullif(trim(m.excel_name),''),'Marketer')
from public.tp_eod_marketer_map m
join public.tp_user_roles r on r.user_id=m.user_id
join auth.users u on u.id=m.user_id
where m.active and coalesce(r.is_active,true)
  and m.site_key in ('myrtle-beach-oceanfront','south-beach')
  and lower(u.email) ~ '^[0-9]{6}@f8[.]local$'
on conflict (user_id,assigned_site) do nothing;

create table if not exists tp_reservation_private.entries (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null,
  user_id uuid not null,
  employee_id text not null check (employee_id ~ '^[0-9]{6}$'),
  marketer_name text not null,
  site_key text not null,
  reservation_number text not null,
  logged_at timestamptz not null default now(),
  constraint tp_reservation_number_by_site check (
    (site_key='myrtle-beach-oceanfront' and reservation_number ~ '^[0-9]{6}$')
    or (site_key='south-beach' and reservation_number ~ '^[0-9]{7}$')
  ),
  unique (site_key,reservation_number),
  unique (user_id,request_id)
);
alter table tp_reservation_private.entries enable row level security;
revoke all on table tp_reservation_private.entries from public, anon, authenticated;
create index if not exists tp_reservation_entries_site_time
  on tp_reservation_private.entries(site_key,logged_at desc,id desc);
create index if not exists tp_reservation_entries_site_emp_time
  on tp_reservation_private.entries(site_key,employee_id,logged_at desc);

-- All privileged work stays in the non-exposed schema. Public RPCs are invoker wrappers.
-- Identity comes from the authenticated user's actual account and an existing session,
-- never from a caller-provided employee number, name, or site assignment.
create or replace function tp_reservation_private.identity_v1()
returns table(uid uuid,emp text,display_name text,is_admin boolean,is_manager boolean)
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_session text := auth.jwt()->>'session_id';
  v_email text;
  v_metadata_name text;
  v_admin boolean;
  v_manager boolean;
begin
  if v_uid is null or v_session is null or
    v_session !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'TourPulse authentication required.' using errcode='42501';
  end if;
  select lower(u.email),nullif(trim(u.raw_user_meta_data->>'first_name'),'')
    into v_email,v_metadata_name from auth.users u
    where u.id=v_uid and (u.banned_until is null or u.banned_until<=now());
  if v_email is null or v_email !~ '^[0-9]{6}@f8[.]local$'
    or v_email is distinct from lower(auth.jwt()->>'email')
    or not exists(select 1 from auth.sessions s where s.id=v_session::uuid and s.user_id=v_uid
      and (s.not_after is null or s.not_after>now()))
    or exists(select 1 from public.tp_user_roles r where r.user_id=v_uid and r.is_active=false)
  then raise exception 'TourPulse account is not active or verified.' using errcode='42501'; end if;
  select a.is_admin,a.is_manager into v_admin,v_manager from public.tp_get_my_console_access() a;
  if not coalesce(v_admin,false) and not exists (
    select 1 from public.tp_user_roles r where r.user_id=v_uid and coalesce(r.is_active,true)
  ) then raise exception 'TourPulse access is not configured.' using errcode='42501'; end if;
  return query select v_uid,split_part(v_email,'@',1),
    coalesce((select m.display_name from tp_reservation_private.members m
      where m.user_id=v_uid and m.active order by m.assigned_site limit 1),
      v_metadata_name,'Employee #'||split_part(v_email,'@',1)),
    coalesce(v_admin,false),coalesce(v_manager,false);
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
    return jsonb_build_object('ok',true,'duplicate',false,'id',v_existing.id);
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
    return jsonb_build_object('ok',true,'duplicate',false,'id',v_existing.id);
  end if;
  -- No other employee identity is returned on duplicate.
  return jsonb_build_object('ok',true,'duplicate',true);
end;
$$;

create or replace function tp_reservation_private.sites_v1()
returns table(site_key text,site_name text)
language plpgsql stable security definer set search_path = ''
as $$
declare v_user record;
begin
  select * into strict v_user from tp_reservation_private.identity_v1();
  if not (v_user.is_admin or v_user.is_manager) then
    raise exception 'Manager access is required.' using errcode='42501';
  end if;
  return query
  select s.site_key,s.site_name from (values
    ('myrtle-beach-oceanfront'::text,'Myrtle Beach Oceanfront'::text),
    ('south-beach'::text,'South Beach Resort'::text)) s(site_key,site_name)
  where v_user.is_admin or exists(
    select 1 from tp_reservation_private.members m
      where m.user_id=v_user.uid and m.active and m.assigned_site=s.site_key
  )
  order by s.site_name;
end;
$$;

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
    select * from tp_reservation_private.entries e where e.site_key=p_site_key
      and e.logged_at>=v_start and e.logged_at<v_end
  ), filtered as materialized (
    select * from period e where (v_emp is null or e.employee_id=v_emp)
      and (v_search is null or e.reservation_number like v_search||'%')
  ), marketers as (
    select employee_id,max(marketer_name) as marketer_name,count(*)::int as reservation_count
    from period group by employee_id
  ), rows_page as (
    select id,employee_id,marketer_name,reservation_number,logged_at from filtered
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

-- Private functions only expose precisely the authorization-checked operations.
revoke all on function tp_reservation_private.identity_v1() from public,anon,authenticated;
revoke all on function tp_reservation_private.log_v1(text,text,uuid) from public,anon,authenticated;
revoke all on function tp_reservation_private.sites_v1() from public,anon,authenticated;
revoke all on function tp_reservation_private.dashboard_v1(text,date,date,text,text,integer,integer) from public,anon,authenticated;
grant execute on function tp_reservation_private.log_v1(text,text,uuid) to authenticated;
grant execute on function tp_reservation_private.sites_v1() to authenticated;
grant execute on function tp_reservation_private.dashboard_v1(text,date,date,text,text,integer,integer) to authenticated;

create or replace function public.tp_log_reservation_v1(p_site_key text,p_reservation_number text,p_request_id uuid)
returns jsonb language sql volatile security invoker set search_path = ''
as $$select tp_reservation_private.log_v1(p_site_key,p_reservation_number,p_request_id)$$;
create or replace function public.tp_get_reservation_tracker_sites_v1()
returns table(site_key text,site_name text) language sql stable security invoker set search_path = ''
as $$select * from tp_reservation_private.sites_v1()$$;
create or replace function public.tp_get_reservation_tracker_dashboard_v1(
  p_site_key text,p_start date,p_end date,p_employee_id text default null,
  p_search text default null,p_offset integer default 0,p_limit integer default 50)
returns jsonb language sql stable security invoker set search_path = ''
as $$select tp_reservation_private.dashboard_v1(p_site_key,p_start,p_end,p_employee_id,p_search,p_offset,p_limit)$$;

revoke all on function public.tp_log_reservation_v1(text,text,uuid) from public,anon,authenticated;
revoke all on function public.tp_get_reservation_tracker_sites_v1() from public,anon,authenticated;
revoke all on function public.tp_get_reservation_tracker_dashboard_v1(text,date,date,text,text,integer,integer) from public,anon,authenticated;
grant execute on function public.tp_log_reservation_v1(text,text,uuid) to authenticated;
grant execute on function public.tp_get_reservation_tracker_sites_v1() to authenticated;
grant execute on function public.tp_get_reservation_tracker_dashboard_v1(text,date,date,text,text,integer,integer) to authenticated;
notify pgrst, 'reload schema';
commit;

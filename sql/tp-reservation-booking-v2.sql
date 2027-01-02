-- Booking fields are optional for older installed clients. NULL means historical
-- booking status was not collected; newly installed clients explicitly submit true/false.
begin;
alter table tp_reservation_private.entries
  add column if not exists booked boolean,
  add column if not exists tour_id text,
  add column if not exists booked_at timestamptz,
  add column if not exists booking_user_id uuid,
  add column if not exists booking_request_id uuid;
alter table tp_reservation_private.entries add constraint tp_reservation_booking_consistency
  check ((booked is true and tour_id is not null and char_length(tour_id) between 1 and 64
    and tour_id=btrim(tour_id) and tour_id !~ '[[:cntrl:]]')
    or (booked is not true and tour_id is null));
alter table tp_reservation_private.entries add constraint tp_reservation_booking_request_pair
  check ((booking_user_id is null)=(booking_request_id is null));
create unique index tp_reservation_booking_request_unique
  on tp_reservation_private.entries(booking_user_id,booking_request_id)
  where booking_request_id is not null;

-- v1 remains installed and supported. New clients use v2 to report booking
-- status; the verified account and the existing first-attribution rule remain authoritative.
create or replace function tp_reservation_private.log_v2(
  p_site_key text,p_reservation_number text,p_request_id uuid,p_booked boolean,p_tid text
)
returns jsonb language plpgsql volatile security definer set search_path=''
as $$
declare
  v_user record;
  v_tid text:=nullif(btrim(p_tid),'');
  v_existing tp_reservation_private.entries%rowtype;
  v_id uuid;
begin
  select * into strict v_user from tp_reservation_private.identity_v1();
  if not v_user.is_admin and not exists(
    select 1 from tp_reservation_private.members m where m.user_id=v_user.uid and m.active
  ) then raise exception 'Reservation Tracker access is not configured for this employee.' using errcode='42501';end if;
  if p_site_key is null or p_reservation_number is null or p_request_id is null or not (
    (p_site_key='myrtle-beach-oceanfront' and p_reservation_number ~ '^[0-9]{6}$') or
    (p_site_key='south-beach' and p_reservation_number ~ '^[0-9]{7}$')
  ) then raise exception 'MBO requires six reservation digits; SBR requires seven.' using errcode='22023';end if;
  if p_booked is null then raise exception 'Choose the booking status.' using errcode='22023';end if;
  if p_booked and (v_tid is null or char_length(v_tid)>64 or v_tid ~ '[[:cntrl:]]')
    then raise exception 'Enter a valid TID when Booked is checked.' using errcode='22023';end if;
  if not p_booked and v_tid is not null
    then raise exception 'A TID is only allowed for a booked reservation.' using errcode='22023';end if;
  -- Serialize retries with identical request IDs. Both original and later
  -- booking requests are retained even after a manager removes the entry.
  perform pg_advisory_xact_lock(hashtextextended(v_user.uid::text||p_request_id::text,0));
  select * into v_existing from tp_reservation_private.entries e
    where (e.user_id=v_user.uid and e.request_id=p_request_id)
       or (e.booking_user_id=v_user.uid and e.booking_request_id=p_request_id)
    order by e.id limit 1 for update;
  if found then
    if v_existing.site_key<>p_site_key or v_existing.reservation_number<>p_reservation_number
      then raise exception 'Submission identifier already used for another reservation.' using errcode='22023';end if;
    if v_existing.removed_at is not null then
      return jsonb_build_object('ok',true,'duplicate',true,'booked_confirmed',false,'booking_updated',false);
    end if;
    if p_booked and v_existing.employee_id=v_user.emp and
         (v_existing.booked is not true or v_existing.tour_id is distinct from v_tid)
      then raise exception 'This submission identifier was already used with different booking information.' using errcode='22023';end if;
    return jsonb_build_object('ok',true,'duplicate',true,'booked_confirmed',
      p_booked and v_existing.employee_id=v_user.emp and v_existing.booked is true and v_existing.tour_id=v_tid,
      'booking_updated',false);
  end if;
  insert into tp_reservation_private.entries
    (request_id,user_id,employee_id,marketer_name,site_key,reservation_number,booked,tour_id,booked_at)
    values(p_request_id,v_user.uid,v_user.emp,v_user.display_name,p_site_key,p_reservation_number,p_booked,v_tid,
      case when p_booked then now() else null end)
    on conflict do nothing returning id into v_id;
  if v_id is not null then
    return jsonb_build_object('ok',true,'duplicate',false,'booked_confirmed',p_booked,'booking_updated',false);
  end if;

  -- Only the marketer currently credited for an active reservation can upgrade
  -- its status from unbooked/unknown to booked. Credit and logged time never change.
  select * into v_existing from tp_reservation_private.entries e
    where e.site_key=p_site_key and e.reservation_number=p_reservation_number and e.removed_at is null for update;
  if not found then raise exception 'The reservation changed while submitting. Please retry.' using errcode='40001';end if;
  if p_booked and v_existing.employee_id=v_user.emp then
    if v_existing.booked is not true then
      update tp_reservation_private.entries
      set booked=true,tour_id=v_tid,booked_at=now(),booking_user_id=v_user.uid,
          booking_request_id=p_request_id,revision=revision+1
      where id=v_existing.id;
      return jsonb_build_object('ok',true,'duplicate',true,'booked_confirmed',true,'booking_updated',true);
    elsif v_existing.tour_id=v_tid then
      return jsonb_build_object('ok',true,'duplicate',true,'booked_confirmed',true,'booking_updated',false);
    else
      raise exception 'This reservation already has a different TID. Contact your manager for correction.' using errcode='22023';
    end if;
  end if;
  -- Do not expose any other employee's identity, booking status, or TID.
  return jsonb_build_object('ok',true,'duplicate',true,'booked_confirmed',false,'booking_updated',false);
end;
$$;
revoke all on function tp_reservation_private.log_v2(text,text,uuid,boolean,text) from public,anon,authenticated;
grant execute on function tp_reservation_private.log_v2(text,text,uuid,boolean,text) to authenticated;
create or replace function public.tp_log_reservation_v2(
  p_site_key text,p_reservation_number text,p_request_id uuid,p_booked boolean,p_tid text default null
)
returns jsonb language sql volatile security invoker set search_path=''
as $$select tp_reservation_private.log_v2(p_site_key,p_reservation_number,p_request_id,p_booked,p_tid)$$;
revoke all on function public.tp_log_reservation_v2(text,text,uuid,boolean,text) from public,anon,authenticated;
grant execute on function public.tp_log_reservation_v2(text,text,uuid,boolean,text) to authenticated;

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
    select id,employee_id,marketer_name,reservation_number,logged_at,revision,booked,tour_id from filtered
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
      e.site_key,e.logged_at,e.booked,e.tour_id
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
      'site_key',site_key,'logged_at',logged_at,'booked',booked,'tour_id',tour_id
    ) order by logged_at,id),'[]'::jsonb)
  ) into v_result from records;
  if (v_result->>'total')::integer>10000
  then raise exception 'Select a shorter date range; an export may contain at most 10,000 reservations.' using errcode='22023';end if;
  return v_result;
end;
$$;
notify pgrst,'reload schema';
commit;

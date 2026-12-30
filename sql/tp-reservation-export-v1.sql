-- Read-only export of the full selected site's reservation log for the selected ET date range.
-- Access is the exact same site-manager/admin scope as the Reservation Tracker dashboard.
begin;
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
    where e.site_key=p_site_key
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
revoke all on function tp_reservation_private.export_v1(text,date,date) from public,anon,authenticated;
grant execute on function tp_reservation_private.export_v1(text,date,date) to authenticated;

create or replace function public.tp_export_reservation_tracker_v1(p_site_key text,p_start date,p_end date)
returns jsonb language sql stable security invoker set search_path = ''
as $$select tp_reservation_private.export_v1(p_site_key,p_start,p_end)$$;
revoke all on function public.tp_export_reservation_tracker_v1(text,date,date) from public,anon,authenticated;
grant execute on function public.tp_export_reservation_tracker_v1(text,date,date) to authenticated;
notify pgrst,'reload schema';
commit;

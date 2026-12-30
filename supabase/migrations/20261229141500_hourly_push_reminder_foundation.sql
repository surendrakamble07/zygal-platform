begin;

create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  endpoint text not null
    check (
      endpoint = btrim(endpoint)
      and length(endpoint) between 1 and 2048
      and endpoint ~* '^https://[^/[:space:]<>\"[:cntrl:]]+(?:[/?][^[:space:]<>\"[:cntrl:]]*)?$'
      and endpoint !~* '[[:cntrl:]]'
      and endpoint !~* '[[:space:]]'
      and endpoint !~* '^https://[^/]*@'
    ),
  p256dh_key text not null
    check (
      p256dh_key = btrim(p256dh_key)
      and length(p256dh_key) between 1 and 512
    ),
  auth_key text not null
    check (
      auth_key = btrim(auth_key)
      and length(auth_key) between 1 and 512
    ),
  enabled boolean not null default true,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  last_successful_delivery_at timestamptz,
  constraint push_subscriptions_profile_unique unique (profile_id),
  constraint push_subscriptions_endpoint_unique unique (endpoint)
);

create index push_subscriptions_enabled_updated_idx
  on public.push_subscriptions (enabled, updated_at);

create table public.hourly_reminder_deliveries (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  scheduled_hour timestamptz not null,
  status text not null default 'claimed'
    check (status in ('claimed', 'sent', 'failed')),
  attempt_count integer not null default 1
    check (attempt_count >= 1),
  claimed_at timestamptz not null default pg_catalog.now(),
  sent_at timestamptz,
  failed_at timestamptz,
  failure_code text,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  constraint hourly_reminder_deliveries_profile_hour_unique
    unique (profile_id, scheduled_hour)
);

create index hourly_reminder_deliveries_status_claimed_idx
  on public.hourly_reminder_deliveries (status, claimed_at);

create index hourly_reminder_deliveries_scheduled_hour_idx
  on public.hourly_reminder_deliveries (scheduled_hour);

comment on table public.hourly_reminder_deliveries is
  'Hourly reminder delivery claims retained for a bounded operational window; planned initial retention is 30 days.';

comment on table public.push_subscriptions is
  'Push endpoint/key records are server-only. The database performs structural HTTPS validation; the delivery Edge Function must resolve DNS and reject loopback, link-local, private, reserved, and otherwise non-public destinations before sending.';

alter table public.push_subscriptions enable row level security;
alter table public.hourly_reminder_deliveries enable row level security;

revoke all on table public.push_subscriptions from public, anon, authenticated, service_role;
revoke all on table public.hourly_reminder_deliveries from public, anon, authenticated, service_role;

create or replace function public.replace_push_subscription(
  p_profile_id uuid,
  p_endpoint text,
  p_p256dh_key text,
  p_auth_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set row_security = off
as $function$
declare
  v_endpoint text;
  v_p256dh_key text;
  v_auth_key text;
  v_profile_exists boolean;
begin
  if p_profile_id is null then
    raise exception 'Employee profile is required'
      using errcode = '22023';
  end if;

  v_endpoint := nullif(pg_catalog.btrim(p_endpoint), '');
  v_p256dh_key := nullif(pg_catalog.btrim(p_p256dh_key), '');
  v_auth_key := nullif(pg_catalog.btrim(p_auth_key), '');

  if v_endpoint is null
     or length(v_endpoint) > 2048
     or v_endpoint !~* '^https://' then
    raise exception 'A valid HTTPS push endpoint is required'
      using errcode = '22023';
  end if;

  if v_p256dh_key is null or length(v_p256dh_key) > 512 then
    raise exception 'A valid push p256dh key is required'
      using errcode = '22023';
  end if;

  if v_auth_key is null or length(v_auth_key) > 512 then
    raise exception 'A valid push auth key is required'
      using errcode = '22023';
  end if;

  if v_endpoint !~* '^https://[^/[:space:]<>\"[:cntrl:]]+(?:[/?][^[:space:]<>\"[:cntrl:]]*)?$'
     or v_endpoint ~* '[[:cntrl:]]'
     or v_endpoint ~* '[[:space:]]'
     or v_endpoint ~* '^https://[^/]*@' then
    raise exception 'A valid HTTPS push endpoint is required'
      using errcode = '22023';
  end if;

  select exists (
    select 1
    from public.profiles as p
    where p.id = p_profile_id
      and p.is_active
  )
  into v_profile_exists;

  if not v_profile_exists then
    raise exception 'Active employee profile was not found'
      using errcode = '42501';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('zygal-push-subscription-replacement', 0)
  );

  -- The global transaction lock serializes all subscription replacements.
  -- This avoids cross-employee endpoint-transfer deadlocks and keeps the
  -- 25-30 employee update volume small.
  delete from public.push_subscriptions as s
  where s.profile_id = p_profile_id
     or s.endpoint = v_endpoint;

  insert into public.push_subscriptions (
    profile_id,
    endpoint,
    p256dh_key,
    auth_key,
    enabled,
    created_at,
    updated_at
  )
  values (
    p_profile_id,
    v_endpoint,
    v_p256dh_key,
    v_auth_key,
    true,
    pg_catalog.now(),
    pg_catalog.now()
  );

  return jsonb_build_object(
    'success', true,
    'replaced', true
  );
exception
  when unique_violation then
    raise exception 'Push subscription conflict'
      using errcode = '23505';
  when others then
    raise;
end;
$function$;

alter function public.replace_push_subscription(uuid, text, text, text) owner to postgres;

revoke all on function public.replace_push_subscription(uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.replace_push_subscription(uuid, text, text, text)
  to service_role;

create or replace function public.list_enabled_push_subscriptions()
returns table (
  profile_id uuid,
  endpoint text,
  p256dh_key text,
  auth_key text
)
language sql
security definer
set search_path = ''
set row_security = off
as $function$
  select
    s.profile_id,
    s.endpoint,
    s.p256dh_key,
    s.auth_key
  from public.push_subscriptions as s
  inner join public.profiles as p
    on p.id = s.profile_id
  where s.enabled
    and p.is_active
  order by s.profile_id;
$function$;

alter function public.list_enabled_push_subscriptions() owner to postgres;

revoke all on function public.list_enabled_push_subscriptions() from public, anon, authenticated;
grant execute on function public.list_enabled_push_subscriptions() to service_role;

create or replace function public.disable_push_subscription(
  p_profile_id uuid
)
returns boolean
language plpgsql
security definer
set search_path = ''
set row_security = off
as $function$
declare
  v_updated_id uuid;
begin
  if p_profile_id is null then
    raise exception 'Employee profile is required'
      using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('zygal-push-subscription-replacement', 0)
  );

  update public.push_subscriptions as s
  set enabled = false,
      updated_at = pg_catalog.now()
  where s.profile_id = p_profile_id
    and s.enabled
  returning s.id into v_updated_id;

  return v_updated_id is not null;
end;
$function$;

alter function public.disable_push_subscription(uuid) owner to postgres;

revoke all on function public.disable_push_subscription(uuid) from public, anon, authenticated;
grant execute on function public.disable_push_subscription(uuid) to service_role;

create or replace function public.claim_hourly_reminder_delivery(
  p_profile_id uuid,
  p_scheduled_hour timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = ''
set row_security = off
as $function$
declare
  v_inserted_id uuid;
begin
  if p_profile_id is null then
    raise exception 'Employee profile is required'
      using errcode = '22023';
  end if;

  if p_scheduled_hour is null then
    raise exception 'Scheduled hour is required'
      using errcode = '22023';
  end if;

  if pg_catalog.date_part('minute', pg_catalog.timezone('UTC', p_scheduled_hour)) <> 30
     or pg_catalog.date_part('second', pg_catalog.timezone('UTC', p_scheduled_hour)) <> 0
     or pg_catalog.date_part('microseconds', pg_catalog.timezone('UTC', p_scheduled_hour)) <> 0 then
    raise exception 'Scheduled hour must correspond to minute 00 in Asia/Kolkata'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from public.profiles as p
    where p.id = p_profile_id
      and p.is_active
  ) then
    raise exception 'Active employee profile was not found'
      using errcode = '42501';
  end if;

  insert into public.hourly_reminder_deliveries (
    profile_id,
    scheduled_hour,
    status,
    attempt_count,
    claimed_at,
    created_at,
    updated_at
  )
  values (
    p_profile_id,
    p_scheduled_hour,
    'claimed',
    1,
    pg_catalog.now(),
    pg_catalog.now(),
    pg_catalog.now()
  )
  on conflict (profile_id, scheduled_hour) do nothing
  returning id into v_inserted_id;

  return v_inserted_id is not null;
end;
$function$;

alter function public.claim_hourly_reminder_delivery(uuid, timestamptz) owner to postgres;

revoke all on function public.claim_hourly_reminder_delivery(uuid, timestamptz)
  from public, anon, authenticated;
grant execute on function public.claim_hourly_reminder_delivery(uuid, timestamptz)
  to service_role;

create or replace function public.is_hourly_reminder_fresh(
  p_scheduled_hour timestamptz
)
returns boolean
language sql
volatile
security definer
set search_path = ''
set row_security = off
as $function$
  select
    p_scheduled_hour is not null
    and pg_catalog.date_part('minute', pg_catalog.timezone('UTC', p_scheduled_hour)) = 30
    and pg_catalog.date_part('second', pg_catalog.timezone('UTC', p_scheduled_hour)) = 0
    and pg_catalog.date_part('microseconds', pg_catalog.timezone('UTC', p_scheduled_hour)) = 0
    and pg_catalog.clock_timestamp() >= p_scheduled_hour
    and pg_catalog.clock_timestamp() - p_scheduled_hour <= interval '5 minutes';
$function$;

alter function public.is_hourly_reminder_fresh(timestamptz) owner to postgres;

revoke all on function public.is_hourly_reminder_fresh(timestamptz)
  from public, anon, authenticated;
grant execute on function public.is_hourly_reminder_fresh(timestamptz)
  to service_role;

create or replace function public.mark_hourly_reminder_sent(
  p_profile_id uuid,
  p_scheduled_hour timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = ''
set row_security = off
as $function$
declare
  v_updated_id uuid;
begin
  if p_profile_id is null or p_scheduled_hour is null then
    raise exception 'Employee and scheduled hour are required'
      using errcode = '22023';
  end if;

  if pg_catalog.date_part('minute', pg_catalog.timezone('UTC', p_scheduled_hour)) <> 30
     or pg_catalog.date_part('second', pg_catalog.timezone('UTC', p_scheduled_hour)) <> 0
     or pg_catalog.date_part('microseconds', pg_catalog.timezone('UTC', p_scheduled_hour)) <> 0 then
    raise exception 'Scheduled hour must correspond to minute 00 in Asia/Kolkata'
      using errcode = '22023';
  end if;

  update public.hourly_reminder_deliveries as d
  set status = 'sent',
      sent_at = pg_catalog.now(),
      failed_at = null,
      failure_code = null,
      updated_at = pg_catalog.now()
  where d.profile_id = p_profile_id
    and d.scheduled_hour = p_scheduled_hour
    and d.status = 'claimed'
  returning d.id into v_updated_id;

  if v_updated_id is null then
    return false;
  end if;

  update public.push_subscriptions as s
  set last_successful_delivery_at = pg_catalog.now(),
      updated_at = pg_catalog.now()
  where s.profile_id = p_profile_id
    and s.enabled;

  return true;
end;
$function$;

alter function public.mark_hourly_reminder_sent(uuid, timestamptz) owner to postgres;

revoke all on function public.mark_hourly_reminder_sent(uuid, timestamptz)
  from public, anon, authenticated;
grant execute on function public.mark_hourly_reminder_sent(uuid, timestamptz)
  to service_role;

create or replace function public.mark_hourly_reminder_failed(
  p_profile_id uuid,
  p_scheduled_hour timestamptz,
  p_failure_code text
)
returns boolean
language plpgsql
security definer
set search_path = ''
set row_security = off
as $function$
declare
  v_updated_id uuid;
begin
  if p_profile_id is null or p_scheduled_hour is null then
    raise exception 'Employee and scheduled hour are required'
      using errcode = '22023';
  end if;

  if pg_catalog.date_part('minute', pg_catalog.timezone('UTC', p_scheduled_hour)) <> 30
     or pg_catalog.date_part('second', pg_catalog.timezone('UTC', p_scheduled_hour)) <> 0
     or pg_catalog.date_part('microseconds', pg_catalog.timezone('UTC', p_scheduled_hour)) <> 0 then
    raise exception 'Scheduled hour must correspond to minute 00 in Asia/Kolkata'
      using errcode = '22023';
  end if;

  if p_failure_code is null
     or pg_catalog.btrim(p_failure_code) = ''
     or length(p_failure_code) > 128 then
    raise exception 'A valid failure code is required'
      using errcode = '22023';
  end if;

  update public.hourly_reminder_deliveries as d
  set status = 'failed',
      failed_at = pg_catalog.now(),
      failure_code = pg_catalog.btrim(p_failure_code),
      updated_at = pg_catalog.now()
  where d.profile_id = p_profile_id
    and d.scheduled_hour = p_scheduled_hour
    and d.status = 'claimed'
  returning d.id into v_updated_id;

  return v_updated_id is not null;
end;
$function$;

alter function public.mark_hourly_reminder_failed(uuid, timestamptz, text) owner to postgres;

revoke all on function public.mark_hourly_reminder_failed(uuid, timestamptz, text)
  from public, anon, authenticated;
grant execute on function public.mark_hourly_reminder_failed(uuid, timestamptz, text)
  to service_role;

notify pgrst, 'reload schema';

commit;

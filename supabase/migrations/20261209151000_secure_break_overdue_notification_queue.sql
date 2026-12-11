-- Restrict the overdue notification queue to trusted backend RPC access.
-- Stale 'sending' recovery is intentionally excluded for a separate decision.
do $$
declare
  v_missing_columns text;
begin
  if to_regclass('public.break_overdue_notifications') is null then
    raise exception 'Required table public.break_overdue_notifications is missing';
  end if;

  if not exists (
    select 1
    from pg_catalog.pg_roles
    where rolname = 'anon'
  ) or not exists (
    select 1
    from pg_catalog.pg_roles
    where rolname = 'authenticated'
  ) or not exists (
    select 1
    from pg_catalog.pg_roles
    where rolname = 'service_role'
  ) then
    raise exception 'Required Supabase API roles are missing';
  end if;

  select string_agg(expected.column_name, ', ' order by expected.column_name)
  into v_missing_columns
  from (
    values
      ('break_event_id', 'bigint', 'NO'),
      ('user_id', 'uuid', 'NO'),
      ('recipient_email', 'text', 'YES'),
      ('status', 'text', 'NO'),
      ('attempt_count', 'integer', 'NO'),
      ('last_error', 'text', 'YES'),
      ('claimed_at', 'timestamp with time zone', 'YES'),
      ('claim_token', 'uuid', 'YES'),
      ('sent_at', 'timestamp with time zone', 'YES'),
      ('created_at', 'timestamp with time zone', 'NO'),
      ('updated_at', 'timestamp with time zone', 'NO')
  ) as expected(column_name, data_type, is_nullable)
  left join information_schema.columns actual
    on actual.table_schema = 'public'
   and actual.table_name = 'break_overdue_notifications'
   and actual.column_name = expected.column_name
  where actual.column_name is null
     or actual.data_type is distinct from expected.data_type
     or actual.is_nullable is distinct from expected.is_nullable;

  if v_missing_columns is not null then
    raise exception
      'Required columns on public.break_overdue_notifications are missing or have unexpected types/nullability: %',
      v_missing_columns;
  end if;

  if to_regprocedure('public.claim_due_break_overdue_notifications(integer)') is null then
    raise exception
      'Required function public.claim_due_break_overdue_notifications(integer) is missing';
  end if;
  if to_regprocedure('public.mark_break_overdue_notification_sent(bigint, uuid)') is null then
    raise exception
      'Required function public.mark_break_overdue_notification_sent(bigint, uuid) is missing';
  end if;
  if to_regprocedure('public.mark_break_overdue_notification_failed(bigint, uuid, text)') is null then
    raise exception
      'Required function public.mark_break_overdue_notification_failed(bigint, uuid, text) is missing';
  end if;

  if not exists (
    select 1
    from pg_catalog.pg_proc p
    where p.oid = to_regprocedure('public.claim_due_break_overdue_notifications(integer)')
      and p.prosecdef
  ) or not exists (
    select 1
    from pg_catalog.pg_proc p
    where p.oid = to_regprocedure('public.mark_break_overdue_notification_sent(bigint, uuid)')
      and p.prosecdef
  ) or not exists (
    select 1
    from pg_catalog.pg_proc p
    where p.oid = to_regprocedure('public.mark_break_overdue_notification_failed(bigint, uuid, text)')
      and p.prosecdef
  ) then
    raise exception 'All required overdue notification functions must be SECURITY DEFINER';
  end if;
end
$$;

alter table public.break_overdue_notifications enable row level security;

revoke all privileges on table public.break_overdue_notifications
  from public, anon, authenticated;

revoke select (
  break_event_id,
  user_id,
  recipient_email,
  status,
  attempt_count,
  last_error,
  claimed_at,
  claim_token,
  sent_at,
  created_at,
  updated_at
) on table public.break_overdue_notifications
  from public, anon, authenticated;

revoke insert (
  break_event_id,
  user_id,
  recipient_email,
  status,
  attempt_count,
  last_error,
  claimed_at,
  claim_token,
  sent_at,
  created_at,
  updated_at
) on table public.break_overdue_notifications
  from public, anon, authenticated;

revoke update (
  break_event_id,
  user_id,
  recipient_email,
  status,
  attempt_count,
  last_error,
  claimed_at,
  claim_token,
  sent_at,
  created_at,
  updated_at
) on table public.break_overdue_notifications
  from public, anon, authenticated;

revoke references (
  break_event_id,
  user_id,
  recipient_email,
  status,
  attempt_count,
  last_error,
  claimed_at,
  claim_token,
  sent_at,
  created_at,
  updated_at
) on table public.break_overdue_notifications
  from public, anon, authenticated;

revoke all privileges on function public.claim_due_break_overdue_notifications(integer)
  from public, anon, authenticated;
grant execute on function public.claim_due_break_overdue_notifications(integer)
  to service_role;

revoke all privileges on function public.mark_break_overdue_notification_sent(bigint, uuid)
  from public, anon, authenticated;
grant execute on function public.mark_break_overdue_notification_sent(bigint, uuid)
  to service_role;

revoke all privileges on function public.mark_break_overdue_notification_failed(bigint, uuid, text)
  from public, anon, authenticated;
grant execute on function public.mark_break_overdue_notification_failed(bigint, uuid, text)
  to service_role;

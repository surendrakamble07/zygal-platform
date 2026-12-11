-- Add a manual-review state for notifications that must never be retried automatically.
-- This migration intentionally does not move or change Event 45.

do $migration$
declare
  v_table_oid oid;
  v_constraint_oid oid;
  v_normalized_definition text;
  v_original_definition constant text :=
    'check((status=any(array[''pending''::text,''sending''::text,''sent''::text,''failed''::text])))';
  v_manual_review_definition constant text :=
    'check((status=any(array[''pending''::text,''sending''::text,''sent''::text,''failed''::text,''manual_review''::text])))';
begin
  v_table_oid := pg_catalog.to_regclass('public.break_overdue_notifications');
  if v_table_oid is null then
    raise exception 'Required table public.break_overdue_notifications is missing';
  end if;

  select c.oid, pg_catalog.regexp_replace(
    pg_catalog.lower(pg_catalog.pg_get_constraintdef(c.oid, true)),
    '[[:space:]]+',
    '',
    'g'
  )
  into v_constraint_oid, v_normalized_definition
  from pg_catalog.pg_constraint c
  where c.conrelid = v_table_oid
    and c.conname = 'break_overdue_notifications_status_check'
    and c.contype = 'c';

  if v_constraint_oid is null then
    raise exception 'Required constraint public.break_overdue_notifications_status_check is missing';
  end if;

  if v_normalized_definition = v_original_definition then
    alter table public.break_overdue_notifications
      drop constraint break_overdue_notifications_status_check;

    alter table public.break_overdue_notifications
      add constraint break_overdue_notifications_status_check
      check (status in ('pending', 'sending', 'sent', 'failed', 'manual_review'));
  elsif v_normalized_definition <> v_manual_review_definition then
    raise exception
      'Constraint public.break_overdue_notifications_status_check does not exactly match the original or intended expression';
  end if;

  select pg_catalog.regexp_replace(
    pg_catalog.lower(pg_catalog.pg_get_constraintdef(c.oid, true)),
    '[[:space:]]+',
    '',
    'g'
  )
  into v_normalized_definition
  from pg_catalog.pg_constraint c
  where c.conrelid = v_table_oid
    and c.conname = 'break_overdue_notifications_status_check'
    and c.contype = 'c';

  if v_normalized_definition is distinct from v_manual_review_definition then
    raise exception
      'Post-change constraint public.break_overdue_notifications_status_check does not exactly match the intended expression';
  end if;
end
$migration$;

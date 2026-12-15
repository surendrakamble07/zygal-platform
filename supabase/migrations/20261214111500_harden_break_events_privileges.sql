-- Limit authenticated break updates to ended_at and remove unused table privileges.
-- This migration does not change RLS policies, identity behavior, or other roles.
do $migration$
declare
  v_table_oid oid := pg_catalog.to_regclass('public.break_events');
  v_column_list text;
begin
  if v_table_oid is null then
    raise exception 'Required table public.break_events is missing';
  end if;

  if not exists (
    select 1
    from pg_catalog.pg_roles r
    where r.rolname = 'authenticated'
  ) then
    raise exception 'Required role authenticated is missing';
  end if;

  if not exists (
    select 1
    from pg_catalog.pg_class c
    where c.oid = v_table_oid
      and c.relrowsecurity
  ) then
    raise exception 'Row-level security is not enabled on public.break_events';
  end if;

  if not exists (
    select 1
    from pg_catalog.pg_attribute a
    where a.attrelid = v_table_oid
      and a.attname = 'ended_at'
      and a.attnum > 0
      and not a.attisdropped
  ) then
    raise exception 'Required column public.break_events.ended_at is missing';
  end if;

  if not exists (
    select 1
    from pg_catalog.pg_attribute a
    where a.attrelid = v_table_oid
      and a.attname = 'id'
      and a.attnum > 0
      and not a.attisdropped
      and a.attidentity = 'a'
  ) then
    raise exception 'Expected public.break_events.id to remain GENERATED ALWAYS AS IDENTITY';
  end if;

  -- The verified baseline has table-level UPDATE. Preserve SELECT and
  -- INSERT, and clear any column-level UPDATE ACLs defensively before
  -- granting the single required column privilege.
  revoke update on table public.break_events from authenticated;

  -- Revoke all per-column UPDATE grants. Column names are read from this
  -- table so the revocation covers every non-dropped column.
  select string_agg(pg_catalog.quote_ident(a.attname), ', ' order by a.attnum)
    into v_column_list
  from pg_catalog.pg_attribute a
  where a.attrelid = v_table_oid
    and a.attnum > 0
    and not a.attisdropped;

  if v_column_list is null then
    raise exception 'Could not enumerate columns on public.break_events';
  end if;

  execute pg_catalog.format(
    'revoke update (%s) on table public.break_events from authenticated',
    v_column_list
  );

  -- Clear any column-level REFERENCES ACLs defensively; the verified live
  -- baseline has no individual column ACL entries.
  execute pg_catalog.format(
    'revoke references (%s) on table public.break_events from authenticated',
    v_column_list
  );

  -- DELETE, TRUNCATE, REFERENCES, TRIGGER, and MAINTAIN are not used by the
  -- reviewed application workflows. No privileges are changed for postgres,
  -- service_role, or any other role.
  revoke delete, truncate, references, trigger, maintain
    on table public.break_events
    from authenticated;

  -- Break end updates only ended_at in the active application.
  grant update (ended_at)
    on table public.break_events
    to authenticated;

  if not pg_catalog.has_table_privilege(
    'authenticated',
    v_table_oid,
    'SELECT'
  ) then
    raise exception 'Authenticated lost required SELECT access to public.break_events';
  end if;

  if not pg_catalog.has_table_privilege(
    'authenticated',
    v_table_oid,
    'INSERT'
  ) then
    raise exception 'Authenticated lost required INSERT access to public.break_events';
  end if;

  if pg_catalog.has_table_privilege(
    'authenticated',
    v_table_oid,
    'UPDATE'
  ) then
    raise exception 'Authenticated still has table-level UPDATE on public.break_events';
  end if;

  if not pg_catalog.has_column_privilege(
    'authenticated',
    v_table_oid,
    'ended_at',
    'UPDATE'
  ) then
    raise exception 'Authenticated is missing required UPDATE access to public.break_events.ended_at';
  end if;

  if exists (
    select 1
    from pg_catalog.pg_attribute a
    where a.attrelid = v_table_oid
      and a.attnum > 0
      and not a.attisdropped
      and a.attname <> 'ended_at'
      and pg_catalog.has_column_privilege(
        'authenticated',
        v_table_oid,
        a.attnum,
        'UPDATE'
      )
  ) then
    raise exception
      'Authenticated retains UPDATE access to a public.break_events column other than ended_at';
  end if;

  if pg_catalog.has_table_privilege(
    'authenticated',
    v_table_oid,
    'DELETE'
  )
     or pg_catalog.has_table_privilege(
       'authenticated',
       v_table_oid,
       'TRUNCATE'
     )
     or pg_catalog.has_table_privilege(
       'authenticated',
       v_table_oid,
       'REFERENCES'
     )
     or pg_catalog.has_table_privilege(
       'authenticated',
       v_table_oid,
       'TRIGGER'
     )
     or pg_catalog.has_table_privilege(
       'authenticated',
       v_table_oid,
       'MAINTAIN'
     ) then
    raise exception
      'Authenticated retains an unnecessary privilege on public.break_events';
  end if;

  if exists (
    select 1
    from pg_catalog.pg_attribute a
    where a.attrelid = v_table_oid
      and a.attnum > 0
      and not a.attisdropped
      and pg_catalog.has_column_privilege(
        'authenticated',
        v_table_oid,
        a.attnum,
        'REFERENCES'
      )
  ) then
    raise exception
      'Authenticated retains REFERENCES access to a public.break_events column';
  end if;
end
$migration$;

-- Rollback (run manually only after reviewing the deployed grant state):
-- The verified pre-migration state granted table-level privileges only;
-- it had no individual column-level ACL entries.
--
-- revoke update (ended_at) on table public.break_events from authenticated;
-- grant select, insert, update, delete, truncate, references, trigger, maintain
--   on table public.break_events to authenticated;
--
-- This rollback restores no grant option and does not change postgres,
-- service_role, other roles, or existing RLS policies.

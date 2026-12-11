do $migration$
declare
  v_table_oid oid;
  v_function_oid oid;
  v_function_definition text;
  v_old_clause constant text := 'on conflict (break_event_id) do nothing';
  v_new_clause constant text := 'on conflict on constraint break_overdue_notifications_pkey do nothing';
  v_default_count smallint;
  v_is_security_definer boolean;
  v_returns_set boolean;
  v_config text[];
  v_argument_names text[];
begin
  v_table_oid := pg_catalog.to_regclass('public.break_overdue_notifications');
  if v_table_oid is null then
    raise exception 'Required table public.break_overdue_notifications is missing';
  end if;

  if not exists (
    select 1
    from pg_catalog.pg_constraint c
    join pg_catalog.pg_attribute a
      on a.attrelid = c.conrelid
     and a.attname = 'break_event_id'
     and not a.attisdropped
    where c.conrelid = v_table_oid
      and c.conname = 'break_overdue_notifications_pkey'
      and c.contype = 'p'
      and pg_catalog.array_length(c.conkey, 1) = 1
      and c.conkey[1] = a.attnum
  ) then
    raise exception
      'Required primary key public.break_overdue_notifications_pkey on break_event_id is missing or has an unexpected definition';
  end if;

  v_function_oid := pg_catalog.to_regprocedure(
    'public.claim_due_break_overdue_notifications(integer)'
  );
  if v_function_oid is null then
    raise exception
      'Required function public.claim_due_break_overdue_notifications(integer) is missing';
  end if;

  select p.pronargdefaults, p.prosecdef, p.proretset, p.proconfig, p.proargnames
  into v_default_count, v_is_security_definer, v_returns_set, v_config, v_argument_names
  from pg_catalog.pg_proc p
  where p.oid = v_function_oid;

  if v_default_count <> 1
     or v_is_security_definer is distinct from true
     or v_returns_set is distinct from true
     or v_argument_names[1] is distinct from 'p_limit'
     or not coalesce(v_config, array[]::text[])
       @> array['search_path=pg_catalog, public'] then
    raise exception
      'Function public.claim_due_break_overdue_notifications(integer) has unexpected arguments, default, security, or search_path configuration';
  end if;

  v_function_definition := pg_catalog.pg_get_functiondef(v_function_oid);
  if pg_catalog.strpos(pg_catalog.upper(v_function_definition), 'RETURNS TABLE') = 0 then
    raise exception
      'Function public.claim_due_break_overdue_notifications(integer) does not have the expected RETURNS TABLE definition';
  end if;

  if pg_catalog.length(v_function_definition)
       - pg_catalog.length(pg_catalog.replace(v_function_definition, v_old_clause, ''))
       <> pg_catalog.length(v_old_clause) then
    raise exception
      'Expected exactly one occurrence of the targeted ON CONFLICT clause in public.claim_due_break_overdue_notifications(integer)';
  end if;

  execute pg_catalog.replace(v_function_definition, v_old_clause, v_new_clause);

  v_function_definition := pg_catalog.pg_get_functiondef(v_function_oid);
  if pg_catalog.length(v_function_definition)
       - pg_catalog.length(pg_catalog.replace(v_function_definition, v_new_clause, ''))
       <> pg_catalog.length(v_new_clause)
     or pg_catalog.strpos(v_function_definition, v_old_clause) > 0 then
    raise exception
      'The targeted ON CONFLICT clause was not replaced exactly once in public.claim_due_break_overdue_notifications(integer)';
  end if;
end
$migration$;

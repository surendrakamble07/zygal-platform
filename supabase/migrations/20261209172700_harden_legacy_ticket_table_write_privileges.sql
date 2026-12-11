do $$
declare
  v_table text;
  v_columns text;
begin
  foreach v_table in array array[
    'ticket_comments',
    'ticket_attachments',
    'ticket_work_logs'
  ] loop
    if to_regclass(format('public.%I', v_table)) is null then
      raise exception 'Required table public.% is missing', v_table;
    end if;

    if not exists (
      select 1
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public'
        and c.relname = v_table
        and c.relrowsecurity
    ) then
      raise exception 'Row-level security must be enabled on public.%', v_table;
    end if;

    select string_agg(format('%I', column_name), ', ' order by ordinal_position)
    into v_columns
    from information_schema.columns
    where table_schema = 'public'
      and table_name = v_table;

    if v_columns is null then
      raise exception 'No columns found for public.%', v_table;
    end if;

    execute format(
      'revoke insert, update, delete, truncate on table public.%I from public, anon, authenticated',
      v_table
    );
    execute format(
      'revoke insert (%1$s), update (%1$s) on table public.%2$I from public, anon, authenticated',
      v_columns,
      v_table
    );
  end loop;
end
$$;

do $$
declare
  v_table text;
  v_column text;
  v_columns text[];
begin
  if to_regprocedure('public.is_lead()') is null
     or to_regprocedure('public.has_project_access(uuid,uuid)') is null
     or to_regprocedure('public.set_ticket_contributions(uuid,jsonb,text)') is null then
    raise exception 'Required ticket-contribution authorization function or existing function is missing';
  end if;

  foreach v_table in array array[
    'profiles',
    'profile_projects',
    'tickets',
    'ticket_assignments',
    'ticket_contributors',
    'ticket_contribution_history'
  ] loop
    if to_regclass(format('public.%I', v_table)) is null then
      raise exception 'Required table public.% is missing', v_table;
    end if;

    v_columns := case v_table
      when 'profiles' then array['id','role','is_active']
      when 'profile_projects' then array['profile_id','project_id']
      when 'tickets' then array['id','project_id','status']
      when 'ticket_assignments' then array['ticket_id','assigned_to']
      when 'ticket_contributors' then array['ticket_id','profile_id','contribution_percent','set_by','set_at']
      else array['ticket_id','profile_id','old_percent','new_percent','change_reason','changed_by','changed_at']
    end;

    foreach v_column in array v_columns loop
      if not exists (
        select 1
        from pg_catalog.pg_attribute a
        join pg_catalog.pg_class c on c.oid = a.attrelid
        join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public'
          and c.relname = v_table
          and a.attname = v_column
          and a.attnum > 0
          and not a.attisdropped
      ) then
        raise exception 'Required column public.%.% is missing', v_table, v_column;
      end if;
    end loop;
  end loop;
end
$$;

create or replace function public.set_ticket_contributions(
  p_ticket_id uuid,
  p_contributions jsonb,
  p_change_reason text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_project uuid;
  v_status text;
  v_item jsonb;
  v_profile_id uuid;
  v_profile_id_text text;
  v_percent numeric;
  v_total numeric := 0;
  v_profile_ids uuid[] := '{}';
  v_existing_saved boolean;
  v_historical_assignee boolean;
  v_old_percent numeric;
  v_profile_active boolean;
begin
  if auth.uid() is null then
    raise exception 'An authenticated caller is required'
      using errcode = '42501';
  end if;

  if not public.is_lead() then
    raise exception 'Only an active Team Lead or Admin can set ticket contributions'
      using errcode = '42501';
  end if;

  if p_ticket_id is null then
    raise exception 'Ticket ID is required'
      using errcode = '22023';
  end if;

  if p_contributions is null
     or pg_catalog.jsonb_typeof(p_contributions) <> 'array' then
    raise exception 'Contributions must be a JSON array'
      using errcode = '22023';
  end if;

  if pg_catalog.jsonb_array_length(p_contributions) = 0 then
    raise exception 'Contributions array cannot be empty'
      using errcode = '22023';
  end if;

  select t.project_id, t.status::text
  into v_project, v_status
  from public.tickets t
  where t.id = p_ticket_id
  for update;

  if not found then
    raise exception 'Ticket not found'
      using errcode = 'P0002';
  end if;

  if not public.has_project_access(auth.uid(), v_project) then
    raise exception 'You are not authorized to set contributions for this ticket'
      using errcode = '42501';
  end if;

  if v_status = 'Approved'
     and (p_change_reason is null or btrim(p_change_reason) = '') then
    raise exception 'A non-empty change reason is required for an approved ticket'
      using errcode = '23514';
  end if;

  for v_item in
    select value
    from pg_catalog.jsonb_array_elements(p_contributions)
  loop
    if pg_catalog.jsonb_typeof(v_item) <> 'object' then
      raise exception 'Every contribution must be a JSON object'
        using errcode = '22023';
    end if;

    if v_item -> 'profile_id' is null
       or pg_catalog.jsonb_typeof(v_item -> 'profile_id') <> 'string'
       or btrim(v_item ->> 'profile_id') = '' then
      raise exception 'Every contribution requires a valid profile_id'
        using errcode = '22023';
    end if;

    v_profile_id_text := v_item ->> 'profile_id';
    if v_profile_id_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
       and v_profile_id_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'Every profile_id must be a valid UUID'
        using errcode = '22023';
    end if;

    v_profile_id := v_profile_id_text::uuid;

    if v_profile_id = any(v_profile_ids) then
      raise exception 'Duplicate profile_id in contributions'
        using errcode = '23505';
    end if;
    v_profile_ids := array_append(v_profile_ids, v_profile_id);

    if v_item -> 'percent' is null
       or pg_catalog.jsonb_typeof(v_item -> 'percent') <> 'number' then
      raise exception 'Every contribution requires a numeric percent'
        using errcode = '22023';
    end if;

    v_percent := (v_item ->> 'percent')::numeric;
    if v_percent is null
       or v_percent <= 0
       or v_percent > 100 then
      raise exception 'Contribution percent must be greater than 0 and no more than 100'
        using errcode = '22023';
    end if;

    v_total := v_total + v_percent;

    select exists (
      select 1
      from public.ticket_contributors tc
      where tc.ticket_id = p_ticket_id
        and tc.profile_id = v_profile_id
    ) into v_existing_saved;

    select exists (
      select 1
      from public.ticket_assignments ta
      where ta.ticket_id = p_ticket_id
        and ta.assigned_to = v_profile_id
    ) into v_historical_assignee;

    if not v_existing_saved and not v_historical_assignee then
      select p.is_active
      into v_profile_active
      from public.profiles p
      where p.id = v_profile_id;

      if not found or not v_profile_active then
        raise exception 'New contributor profile does not exist or is inactive'
          using errcode = '22023';
      end if;

      if not exists (
        select 1
        from public.profile_projects pp
        where pp.profile_id = v_profile_id
          and pp.project_id = v_project
      ) then
        raise exception 'New contributor is not authorized for the ticket project'
          using errcode = '42501';
      end if;
    end if;
  end loop;

  if exists (
    select 1
    from public.ticket_contributors tc
    where tc.ticket_id = p_ticket_id
      and not (tc.profile_id = any(v_profile_ids))
  ) then
    raise exception 'Contributions payload must include every existing saved contributor'
      using errcode = '23514';
  end if;

  if v_total <> 100 then
    raise exception 'Contribution percentages must total exactly 100'
      using errcode = '23514';
  end if;

  for v_item in
    select value
    from pg_catalog.jsonb_array_elements(p_contributions)
  loop
    v_profile_id := (v_item ->> 'profile_id')::uuid;
    v_percent := (v_item ->> 'percent')::numeric;

    select tc.contribution_percent
    into v_old_percent
    from public.ticket_contributors tc
    where tc.ticket_id = p_ticket_id
      and tc.profile_id = v_profile_id;

    if found then
      insert into public.ticket_contribution_history (
        ticket_id,
        profile_id,
        old_percent,
        new_percent,
        change_reason,
        changed_by
      )
      values (
        p_ticket_id,
        v_profile_id,
        v_old_percent,
        v_percent,
        p_change_reason,
        auth.uid()
      );
    end if;

    insert into public.ticket_contributors (
      ticket_id,
      profile_id,
      contribution_percent,
      set_by,
      set_at
    )
    values (
      p_ticket_id,
      v_profile_id,
      v_percent,
      auth.uid(),
      pg_catalog.now()
    )
    on conflict (ticket_id, profile_id) do update
    set
      contribution_percent = excluded.contribution_percent,
      set_by = auth.uid(),
      set_at = pg_catalog.now();
  end loop;
end
$$;

revoke execute on function public.set_ticket_contributions(uuid, jsonb, text)
  from public, anon, service_role;
grant execute on function public.set_ticket_contributions(uuid, jsonb, text)
  to authenticated;

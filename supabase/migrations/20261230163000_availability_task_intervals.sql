begin;

do $migration$
declare
  v_missing text;
begin
  foreach v_missing in array array[
    'availability_status',
    'profiles',
    'projects',
    'sites',
    'jobs',
    'engineers',
    'tickets',
    'ticket_assignments',
    'profile_projects'
  ] loop
    if to_regclass(pg_catalog.format('public.%I', v_missing)) is null then
      raise exception 'Required table public.% is missing', v_missing;
    end if;
  end loop;

  if to_regprocedure('public.is_staff()') is null
     or to_regprocedure('public.is_lead()') is null
     or to_regprocedure('public.is_admin()') is null
     or to_regprocedure('public.has_project_access(uuid, uuid)') is null then
    raise exception 'Required availability authorization functions are missing';
  end if;

  if not exists (
    select 1
    from pg_catalog.pg_attribute as a
    join pg_catalog.pg_class as c
      on c.oid = a.attrelid
    join pg_catalog.pg_namespace as n
      on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname = 'availability_status'
      and a.attnum > 0
      and not a.attisdropped
      and a.attname = 'user_id'
  )
     or not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'availability_status'
      and column_name = 'status'
  )
     or not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'availability_status'
      and column_name = 'remark'
  )
     or not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'availability_status'
      and column_name = 'since'
  )
     or not exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'availability_status'
      and column_name = 'updated_at'
  ) then
    raise exception 'public.availability_status does not have the required Busy/Free snapshot columns';
  end if;

  if exists (
    select 1
    from (
      values
        ('profiles', 'id'),
        ('projects', 'id'),
        ('sites', 'id'),
        ('sites', 'project_id'),
        ('sites', 'deleted_at'),
        ('sites', 'status'),
        ('jobs', 'id'),
        ('jobs', 'site_id'),
        ('jobs', 'call_taken_by'),
        ('jobs', 'deleted_at'),
        ('engineers', 'id'),
        ('engineers', 'is_active'),
        ('tickets', 'id'),
        ('tickets', 'project_id'),
        ('tickets', 'site_id'),
        ('ticket_assignments', 'ticket_id'),
        ('ticket_assignments', 'assigned_to'),
        ('ticket_assignments', 'is_current'),
        ('profile_projects', 'profile_id'),
        ('profile_projects', 'project_id')
    ) as required(table_name, column_name)
    left join information_schema.columns as actual
      on actual.table_schema = 'public'
     and actual.table_name = required.table_name
     and actual.column_name = required.column_name
    where actual.column_name is null
  ) then
    raise exception 'Required availability task attribution columns are missing';
  end if;
end
$migration$;

create table public.availability_task_intervals (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete restrict,
  task_kind text not null
    check (task_kind in ('general', 'site', 'job', 'ticket')),
  task_id uuid,
  project_id uuid references public.projects(id) on delete restrict,
  site_id uuid references public.sites(id) on delete restrict,
  job_id uuid references public.jobs(id) on delete restrict,
  ticket_id uuid references public.tickets(id) on delete restrict,
  engineer_id uuid references public.engineers(id) on delete restrict,
  remark text,
  started_at timestamptz not null default pg_catalog.clock_timestamp(),
  ended_at timestamptz,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint availability_interval_remark_valid
    check (
      remark is null
      or (
        pg_catalog.btrim(remark) <> ''
        and remark = pg_catalog.btrim(remark)
        and pg_catalog.length(remark) <= 2000
      )
    ),
  constraint availability_interval_time_valid
    check (ended_at is null or ended_at >= started_at),
  constraint availability_interval_task_consistent
    check (
      (
        task_kind = 'general'
        and task_id is null
        and project_id is not null
        and site_id is null
        and job_id is null
        and ticket_id is null
      )
      or
      (
        task_kind = 'general'
        and task_id is null
        and project_id is null
        and site_id is null
        and job_id is null
        and ticket_id is null
      )
      or
      (
        task_kind = 'site'
        and task_id = site_id
        and project_id is not null
        and site_id is not null
        and job_id is null
        and ticket_id is null
      )
      or
      (
        task_kind = 'job'
        and task_id = job_id
        and project_id is not null
        and site_id is not null
        and job_id is not null
        and ticket_id is null
      )
      or
      (
        task_kind = 'ticket'
        and task_id = ticket_id
        and project_id is not null
        and site_id is not null
        and job_id is null
        and ticket_id is not null
      )
    )
);

create unique index availability_open_profile_site_idx
  on public.availability_task_intervals(profile_id, site_id)
  where ended_at is null and task_kind = 'site';

create unique index availability_open_profile_job_idx
  on public.availability_task_intervals(profile_id, job_id)
  where ended_at is null and task_kind = 'job';

create unique index availability_open_profile_ticket_idx
  on public.availability_task_intervals(profile_id, ticket_id)
  where ended_at is null and task_kind = 'ticket';

create unique index availability_open_profile_general_project_idx
  on public.availability_task_intervals(profile_id, project_id)
  where ended_at is null
    and task_kind = 'general'
    and project_id is not null;

create unique index availability_open_profile_general_unattributed_idx
  on public.availability_task_intervals(profile_id)
  where ended_at is null
    and task_kind = 'general'
    and project_id is null;

create index availability_open_profile_idx
  on public.availability_task_intervals(profile_id, started_at)
  where ended_at is null;

create index availability_profile_time_idx
  on public.availability_task_intervals(profile_id, started_at, ended_at);

create index availability_project_time_idx
  on public.availability_task_intervals(project_id, started_at, ended_at);

create index availability_site_time_idx
  on public.availability_task_intervals(site_id, started_at, ended_at);

alter table public.availability_task_intervals enable row level security;

alter table public.availability_task_intervals owner to postgres;

revoke all on table public.availability_task_intervals
  from public, anon, authenticated, service_role;

grant select on table public.availability_task_intervals
  to authenticated;

revoke insert, update, delete on table public.availability_status
  from public, anon, authenticated;

create policy availability_intervals_read
  on public.availability_task_intervals
  for select
  to authenticated
  using (
    profile_id = auth.uid()
    or public.is_admin()
    or (
      public.is_lead()
      and project_id is not null
      and public.has_project_access(auth.uid(), project_id)
    )
  );

create or replace function public.start_availability_busy(
  p_task_kind text,
  p_task_id uuid default null,
  p_project_id uuid default null,
  p_engineer_id uuid default null,
  p_remark text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
set row_security = off
as $function$
declare
  v_profile_id uuid := auth.uid();
  v_project_id uuid;
  v_site_id uuid;
  v_job_id uuid;
  v_ticket_id uuid;
  v_task_id uuid := p_task_id;
  v_engineer_id uuid;
  v_remark text;
  v_interval_id uuid;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_since timestamptz;
begin
  if v_profile_id is null or not public.is_staff() then
    raise exception 'Active staff user is required'
      using errcode = '42501';
  end if;

  v_remark := nullif(pg_catalog.btrim(p_remark), '');
  if v_remark is not null and pg_catalog.length(v_remark) > 2000 then
    raise exception 'Remark is too long'
      using errcode = '22023';
  end if;

  if p_engineer_id is not null then
    select e.id
      into v_engineer_id
    from public.engineers as e
    where e.id = p_engineer_id
      and e.is_active;
    if v_engineer_id is null then
      raise exception 'Engineer is unavailable'
        using errcode = '22023';
    end if;
  end if;

  if p_task_kind = 'general' then
    v_project_id := p_project_id;
    v_task_id := null;
    if v_project_id is not null
       and not public.has_project_access(v_profile_id, v_project_id) then
      raise exception 'Project access is required'
        using errcode = '42501';
    end if;
  elsif p_task_kind = 'site' then
    if v_task_id is null then
      raise exception 'Site task is required'
        using errcode = '22023';
    end if;
    select s.project_id
      into v_project_id
    from public.sites as s
    where s.id = v_task_id
      and s.deleted_at is null
      and s.status = 'Active';
    if v_project_id is null then
      raise exception 'Active site was not found'
        using errcode = '22023';
    end if;
    if not public.has_project_access(v_profile_id, v_project_id) then
      raise exception 'Project access is required'
        using errcode = '42501';
    end if;
    v_site_id := v_task_id;
  elsif p_task_kind = 'job' then
    if v_task_id is null then
      raise exception 'Job task is required'
        using errcode = '22023';
    end if;
    select s.project_id, j.site_id
      into v_project_id, v_site_id
    from public.jobs as j
    join public.sites as s
      on s.id = j.site_id
    where j.id = v_task_id
      and j.deleted_at is null
      and j.call_taken_by = v_profile_id
      and s.deleted_at is null;
    if v_project_id is null then
      raise exception 'Job is unavailable or not owned by employee'
        using errcode = '42501';
    end if;
    if not public.has_project_access(v_profile_id, v_project_id) then
      raise exception 'Project access is required'
        using errcode = '42501';
    end if;
    v_job_id := v_task_id;
  elsif p_task_kind = 'ticket' then
    if v_task_id is null then
      raise exception 'Ticket task is required'
        using errcode = '22023';
    end if;
    select t.project_id, t.site_id
      into v_project_id, v_site_id
    from public.tickets as t
    where t.id = v_task_id
      and exists (
        select 1
        from public.ticket_assignments as a
        where a.ticket_id = t.id
          and a.assigned_to = v_profile_id
          and a.is_current
      );
    if v_project_id is null then
      raise exception 'Ticket is unavailable or not currently assigned'
        using errcode = '42501';
    end if;
    if not public.has_project_access(v_profile_id, v_project_id) then
      raise exception 'Project access is required'
        using errcode = '42501';
    end if;
    v_ticket_id := v_task_id;
  else
    raise exception 'Invalid task kind'
      using errcode = '22023';
  end if;

  perform 1
  from public.availability_status as s
  where s.user_id = v_profile_id
  for update;

  insert into public.availability_status (
    user_id,
    status,
    remark,
    since,
    updated_at
  )
  values (
    v_profile_id,
    'Busy',
    v_remark,
    v_now,
    v_now
  )
  on conflict (user_id) do update
  set status = 'Busy',
      remark = excluded.remark,
      updated_at = excluded.updated_at;

  insert into public.availability_task_intervals (
    profile_id,
    task_kind,
    task_id,
    project_id,
    site_id,
    job_id,
    ticket_id,
    engineer_id,
    remark,
    started_at,
    updated_at
  )
  values (
    v_profile_id,
    p_task_kind,
    v_task_id,
    v_project_id,
    v_site_id,
    v_job_id,
    v_ticket_id,
    v_engineer_id,
    v_remark,
    v_now,
    v_now
  )
  returning id into v_interval_id;

  select pg_catalog.min(i.started_at)
    into v_since
  from public.availability_task_intervals as i
  where i.profile_id = v_profile_id
    and i.ended_at is null;

  update public.availability_status as s
  set status = 'Busy',
      remark = v_remark,
      since = v_since,
      updated_at = v_now
  where s.user_id = v_profile_id;

  return v_interval_id;
end;
$function$;

create or replace function public.close_availability_task_intervals(
  p_interval_ids uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set row_security = off
as $function$
declare
  v_profile_id uuid := auth.uid();
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_closed_count integer := 0;
  v_open_count integer;
  v_since timestamptz;
  v_remark text;
begin
  if v_profile_id is null or not public.is_staff() then
    raise exception 'Active staff user is required'
      using errcode = '42501';
  end if;

  if p_interval_ids is null then
    raise exception 'Interval IDs are required'
      using errcode = '22023';
  end if;

  perform 1
  from public.availability_status as s
  where s.user_id = v_profile_id
  for update;

  if pg_catalog.array_length(p_interval_ids, 1) is not null then
    if exists (
      select 1
      from unnest(p_interval_ids) as requested(id)
      where requested.id is null
    ) then
      raise exception 'Invalid interval ID'
        using errcode = '22023';
    end if;

    perform 1
    from public.availability_task_intervals as i
    where i.profile_id = v_profile_id
      and i.ended_at is null
      and i.id = any(p_interval_ids)
    for update;

    update public.availability_task_intervals as i
    set ended_at = v_now,
        updated_at = v_now
    where i.profile_id = v_profile_id
      and i.ended_at is null
      and i.id = any(p_interval_ids)
      and i.started_at <= v_now;
    get diagnostics v_closed_count = row_count;
  end if;

  select pg_catalog.count(*)::integer
    into v_open_count
  from public.availability_task_intervals as i
  where i.profile_id = v_profile_id
    and i.ended_at is null;

  if v_open_count > 0 then
    select pg_catalog.min(i.started_at)
      into v_since
    from public.availability_task_intervals as i
    where i.profile_id = v_profile_id
      and i.ended_at is null;

    select i.remark
      into v_remark
    from public.availability_task_intervals as i
    where i.profile_id = v_profile_id
      and i.ended_at is null
    order by i.started_at desc
    limit 1;

    insert into public.availability_status (
      user_id,
      status,
      remark,
      since,
      updated_at
    )
    values (
      v_profile_id,
      'Busy',
      v_remark,
      v_since,
      v_now
    )
    on conflict (user_id) do update
    set status = 'Busy',
        remark = excluded.remark,
        since = excluded.since,
        updated_at = excluded.updated_at;
  else
    insert into public.availability_status (
      user_id,
      status,
      remark,
      since,
      updated_at
    )
    values (
      v_profile_id,
      'Free',
      null,
      v_now,
      v_now
    )
    on conflict (user_id) do update
    set status = 'Free',
        remark = null,
        since = excluded.since,
        updated_at = excluded.updated_at;
  end if;

  return jsonb_build_object(
    'closed_count', v_closed_count,
    'open_count', v_open_count,
    'status', case when v_open_count > 0 then 'Busy' else 'Free' end
  );
end;
$function$;

alter function public.start_availability_busy(text, uuid, uuid, uuid, text) owner to postgres;
revoke all on function public.start_availability_busy(text, uuid, uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.start_availability_busy(text, uuid, uuid, uuid, text)
  to authenticated;

alter function public.close_availability_task_intervals(uuid[]) owner to postgres;
revoke all on function public.close_availability_task_intervals(uuid[])
  from public, anon, authenticated, service_role;
grant execute on function public.close_availability_task_intervals(uuid[])
  to authenticated;

notify pgrst, 'reload schema';

commit;

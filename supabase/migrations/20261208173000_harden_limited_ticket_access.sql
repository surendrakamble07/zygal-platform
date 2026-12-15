do $$
declare
  v_table text;
  v_ticket_tables text[] := array[
    'ticket_assignments',
    'ticket_attachments',
    'ticket_chat_reads',
    'ticket_comments',
    'ticket_contribution_history',
    'ticket_contributors',
    'ticket_messages',
    'ticket_notifications',
    'ticket_plans',
    'ticket_reviews',
    'ticket_work_logs',
    'tickets'
  ];
begin
  if to_regprocedure('public.is_staff()') is null then
    raise exception 'Required function public.is_staff() is missing';
  end if;
  if to_regprocedure('public.is_lead()') is null then
    raise exception 'Required function public.is_lead() is missing';
  end if;
  if to_regclass('public.profiles') is null then
    raise exception 'Required table public.profiles is missing';
  end if;
  if to_regclass('public.profile_projects') is null then
    raise exception 'Required table public.profile_projects is missing';
  end if;
  if to_regprocedure('public.close_ticket(uuid)') is null
     or to_regprocedure('public.reopen_ticket(uuid,text)') is null
     or to_regprocedure('public.mark_ticket_chat_read(uuid)') is null then
    raise exception 'Required ticket review or chat function is missing';
  end if;

  foreach v_table in array v_ticket_tables loop
    if to_regclass(format('public.%I', v_table)) is null then
      raise exception 'Required table public.% is missing', v_table;
    end if;
  end loop;
end
$$;

create or replace function public.profile_has_project_access_internal(
  p_profile uuid,
  p_project uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    exists (
      select 1
      from public.profiles pr
      where pr.id = p_profile
        and pr.role = 'admin'
        and pr.is_active
    )
    or exists (
      select 1
      from public.profile_projects pp
      join public.profiles pr on pr.id = pp.profile_id
      where pp.profile_id = p_profile
        and pp.project_id = p_project
        and pr.is_active
    )
$$;

revoke all on function public.profile_has_project_access_internal(uuid, uuid)
  from public, anon, authenticated, service_role;

create or replace function public.has_project_access(p_profile uuid, p_project uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (
    coalesce(auth.role() = 'service_role', false)
    or (p_profile = auth.uid() and public.is_staff())
  ) and public.profile_has_project_access_internal(p_profile, p_project)
$$;

create or replace function public.ticket_project_id(p_ticket_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select t.project_id
  from public.tickets t
  where t.id = p_ticket_id
    and (
      coalesce(auth.role() = 'service_role', false)
      or (
        public.is_staff()
        and public.has_project_access(auth.uid(), t.project_id)
      )
    )
$$;

create or replace function public.can_access_ticket_chat(p_ticket_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (
    coalesce(auth.role() = 'service_role', false)
    or public.is_staff()
  ) and (
    exists (
      select 1
      from public.ticket_assignments a
      where a.ticket_id = p_ticket_id
        and a.assigned_to = auth.uid()
        and a.is_current
    )
    or (
      public.is_lead()
      and public.has_project_access(
        auth.uid(),
        public.ticket_project_id(p_ticket_id)
      )
    )
  )
$$;

revoke all on function public.has_project_access(uuid, uuid) from public, anon;
grant execute on function public.has_project_access(uuid, uuid) to authenticated, service_role;
revoke all on function public.ticket_project_id(uuid) from public, anon;
grant execute on function public.ticket_project_id(uuid) to authenticated, service_role;
revoke all on function public.can_access_ticket_chat(uuid) from public, anon;
grant execute on function public.can_access_ticket_chat(uuid) to authenticated, service_role;

create or replace function public.assign_ticket(
  p_ticket_id uuid,
  p_employee_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_project uuid;
  v_employee_name text;
  v_employee_is_active boolean;
  v_employee_role text;
  v_project_name text;
begin
  if auth.uid() is null or not public.is_lead() then
    raise exception 'An active Team Lead or Admin is required to assign tickets'
      using errcode = '42501';
  end if;

  select project_id into v_project
  from public.tickets
  where id = p_ticket_id;

  if v_project is null then
    raise exception 'Ticket not found'
      using errcode = '02000';
  end if;

  if not public.has_project_access(auth.uid(), v_project) then
    raise exception 'You are not authorized to assign tickets for this project'
      using errcode = '42501';
  end if;

  select full_name, is_active, role::text
  into v_employee_name, v_employee_is_active, v_employee_role
  from public.profiles
  where id = p_employee_id;

  if not found then
    raise exception 'Employee not found'
      using errcode = '02000';
  end if;

  if not v_employee_is_active then
    raise exception 'Inactive employees cannot be assigned tickets'
      using errcode = '42501';
  end if;

  if v_employee_role not in ('support', 'team_lead', 'admin') then
    raise exception 'Only active staff employees can be assigned tickets'
      using errcode = '42501';
  end if;

  if not public.profile_has_project_access_internal(p_employee_id, v_project) then
    select name into v_project_name
    from public.projects
    where id = v_project;
    raise exception '% is not authorized for %. Please ask Admin to grant project access first.',
      v_employee_name, v_project_name
      using errcode = '42501';
  end if;

  update public.ticket_assignments
  set is_current = false, unassigned_at = now()
  where ticket_id = p_ticket_id and is_current;

  insert into public.ticket_assignments (ticket_id, assigned_to)
  values (p_ticket_id, p_employee_id);

  update public.tickets
  set status = 'Assigned'
  where id = p_ticket_id and status = 'Unassigned';
end
$$;

create or replace function public.submit_ticket(p_ticket_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_project uuid;
  v_site text;
  v_employee_name text;
begin
  if auth.uid() is null or not public.is_staff() then
    raise exception 'An active staff user is required to submit tickets'
      using errcode = '42501';
  end if;

  update public.tickets
  set status = 'Submitted'
  where id = p_ticket_id
    and status in ('Assigned', 'In Progress', 'Reopened')
    and exists (
      select 1
      from public.ticket_assignments a
      where a.ticket_id = p_ticket_id
        and a.assigned_to = auth.uid()
        and a.is_current
    )
  returning project_id into v_project;

  if v_project is null then
    raise exception 'This ticket cannot be submitted right now, or you are not its current assignee.'
      using errcode = '42501';
  end if;

  insert into public.ticket_reviews (ticket_id, reviewed_by, action)
  values (p_ticket_id, auth.uid(), 'Submitted');

  select s.branch_code, p.full_name
  into v_site, v_employee_name
  from public.tickets t
  join public.sites s on s.id = t.site_id
  join public.profiles p on p.id = auth.uid()
  where t.id = p_ticket_id;

  insert into public.ticket_notifications (ticket_id, recipient_id, type, message)
  select p_ticket_id, pr.id, 'Submitted',
    format('Employee %s has submitted ticket for %s for review.', v_employee_name, v_site)
  from public.profiles pr
  where pr.is_active
    and (
      pr.role = 'admin'
      or (
        pr.role = 'team_lead'
        and public.profile_has_project_access_internal(pr.id, v_project)
      )
    );
end
$$;

revoke all on function public.assign_ticket(uuid, uuid) from public, anon;
grant execute on function public.assign_ticket(uuid, uuid) to authenticated, service_role;
revoke all on function public.submit_ticket(uuid) from public, anon;
grant execute on function public.submit_ticket(uuid) to authenticated, service_role;

revoke all on function public.close_ticket(uuid) from public, anon;
grant execute on function public.close_ticket(uuid) to authenticated, service_role;
revoke all on function public.reopen_ticket(uuid, text) from public, anon;
grant execute on function public.reopen_ticket(uuid, text) to authenticated, service_role;
revoke all on function public.mark_ticket_chat_read(uuid) from public, anon;
grant execute on function public.mark_ticket_chat_read(uuid) to authenticated, service_role;

do $$
declare
  v_table text;
  v_ticket_tables text[] := array[
    'ticket_assignments',
    'ticket_attachments',
    'ticket_chat_reads',
    'ticket_comments',
    'ticket_contribution_history',
    'ticket_contributors',
    'ticket_messages',
    'ticket_notifications',
    'ticket_plans',
    'ticket_reviews',
    'ticket_work_logs',
    'tickets'
  ];
begin
  foreach v_table in array v_ticket_tables loop
    execute format('alter table public.%I enable row level security', v_table);
    execute format('drop policy if exists staff_only_ticket_access on public.%I', v_table);
    execute format(
      'create policy staff_only_ticket_access on public.%I as restrictive for all to authenticated using (public.is_staff()) with check (public.is_staff())',
      v_table
    );
  end loop;
end
$$;

notify pgrst, 'reload schema';

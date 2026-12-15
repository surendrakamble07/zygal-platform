do $$
begin
  if to_regclass('public.profiles') is null
     or to_regclass('public.projects') is null
     or to_regclass('public.profile_projects') is null
     or to_regclass('public.tickets') is null
     or to_regclass('public.ticket_assignments') is null then
    raise exception 'Required ticket-assignment tables are missing';
  end if;

  if to_regprocedure('public.is_lead()') is null
     or to_regprocedure('public.has_project_access(uuid, uuid)') is null
     or to_regprocedure('public.profile_has_project_access_internal(uuid, uuid)') is null then
    raise exception 'Required ticket-assignment authorization functions are missing';
  end if;
end
$$;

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

revoke all on function public.assign_ticket(uuid, uuid)
  from public, anon, service_role;
grant execute on function public.assign_ticket(uuid, uuid) to authenticated;

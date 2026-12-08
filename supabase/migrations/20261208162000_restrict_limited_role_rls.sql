-- Limited accounts may authenticate and manage their own session, but cannot
-- satisfy the broad staff policies used to access application data.
create or replace function public.is_staff()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and p.is_active
      and p.role::text in ('support', 'team_lead', 'admin')
  )
$$;

create or replace function public.is_active_user()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and p.is_active
  )
$$;

revoke all on function public.is_active_user() from public, anon;
grant execute on function public.is_active_user() to authenticated;

drop policy if exists profiles_read_self on public.profiles;
create policy profiles_read_self on public.profiles for select to authenticated
  using (id = auth.uid());

create or replace function public.start_session(p_user_agent text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  if not public.is_active_user() then
    raise exception 'Account is not active' using errcode = '42501';
  end if;

  update public.user_sessions
     set ended_at = last_active_at, end_reason = 'timeout'
   where user_id = auth.uid() and ended_at is null
     and last_active_at < now() - interval '15 minutes';

  insert into public.user_sessions (user_id, user_agent)
  values (auth.uid(), left(p_user_agent, 300))
  on conflict (user_id) where ended_at is null
  do update set last_active_at = now()
  returning id into v_id;

  return v_id;
end $$;

create or replace function public.session_heartbeat(p_session_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_active_user() then
    raise exception 'Account is not active' using errcode = '42501';
  end if;

  update public.user_sessions
     set ended_at = last_active_at, end_reason = 'timeout'
   where id = p_session_id and user_id = auth.uid() and ended_at is null
     and last_active_at < now() - interval '15 minutes';

  update public.user_sessions
     set last_active_at = now()
   where id = p_session_id and user_id = auth.uid() and ended_at is null;

  return found;
end $$;

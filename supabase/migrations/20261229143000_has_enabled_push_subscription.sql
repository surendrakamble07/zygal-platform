begin;

create or replace function public.has_enabled_push_subscription(
  p_profile_id uuid
)
returns boolean
language sql
security definer
set search_path = ''
set row_security = off
as $function$
  select exists (
    select 1
    from public.push_subscriptions as s
    inner join public.profiles as p
      on p.id = s.profile_id
    where s.profile_id = p_profile_id
      and s.enabled
      and p.is_active
  );
$function$;

alter function public.has_enabled_push_subscription(uuid) owner to postgres;

revoke all on function public.has_enabled_push_subscription(uuid)
  from public, anon, authenticated;
grant execute on function public.has_enabled_push_subscription(uuid)
  to service_role;

notify pgrst, 'reload schema';

commit;

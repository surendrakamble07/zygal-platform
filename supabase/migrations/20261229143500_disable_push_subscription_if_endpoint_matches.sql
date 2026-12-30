begin;

create or replace function public.disable_push_subscription_if_endpoint_matches(
  p_profile_id uuid,
  p_endpoint text
)
returns boolean
language plpgsql
security definer
set search_path = ''
set row_security = off
as $function$
declare
  v_updated_id uuid;
begin
  if p_profile_id is null
     or p_endpoint is null
     or pg_catalog.btrim(p_endpoint) = '' then
    return false;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('zygal-push-subscription-replacement', 0)
  );

  update public.push_subscriptions as s
  set enabled = false,
      updated_at = pg_catalog.now()
  where s.profile_id = p_profile_id
    and s.endpoint = p_endpoint
    and s.enabled
  returning s.id into v_updated_id;

  return v_updated_id is not null;
end;
$function$;

alter function public.disable_push_subscription_if_endpoint_matches(
  uuid,
  text
) owner to postgres;

revoke all on function public.disable_push_subscription_if_endpoint_matches(
  uuid,
  text
) from public, anon, authenticated;

grant execute on function public.disable_push_subscription_if_endpoint_matches(
  uuid,
  text
) to service_role;

notify pgrst, 'reload schema';

commit;

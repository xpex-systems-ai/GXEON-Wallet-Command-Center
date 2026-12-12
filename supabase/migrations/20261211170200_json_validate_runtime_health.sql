-- Read-only server-side connectivity probe. No financial records or secrets returned.
create or replace function public.json_validate_runtime_health()
returns jsonb language sql stable security invoker
set search_path=pg_catalog,json_validate as $$
  select jsonb_build_object(
    'database','postgresql',
    'schemaVersion','20261211170100',
    'reservationAvailable',to_regprocedure('public.json_validate_reserve_payment_intent_once(text,text,text,jsonb)') is not null,
    'rlsEnabled',(select count(*)=9 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='json_validate' and c.relkind='r' and c.relrowsecurity)
  )
$$;
revoke all on function public.json_validate_runtime_health() from public,anon,authenticated;
grant execute on function public.json_validate_runtime_health() to service_role;

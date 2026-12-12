-- A controlled commercial pilot reserves at most 10 authorizations (0.01 USDC each).
-- Count even interrupted/expired reservations: never silently recycle a financial slot.
create or replace function public.json_validate_reserve_pilot_intent(
 p_id text,p_request_hash text,p_first_block text
)
returns jsonb language plpgsql security invoker set search_path=pg_catalog,json_validate as $$
declare v_payload jsonb;
begin
 perform pg_advisory_xact_lock(8453,40201);
 select payload into v_payload from json_validate.payment_intents where id=p_id;
 if found then
  if v_payload->>'pilot' is distinct from 'commercial_v1' then
    raise exception 'PILOT_INTENT_SCOPE_CONFLICT' using errcode='23505';
  end if;
 else
  if (select count(*) from json_validate.payment_intents where payload->>'pilot'='commercial_v1') >= 10 then
    raise exception 'PILOT_LIMIT_REACHED' using errcode='P0001';
  end if;
 end if;
 return public.json_validate_reserve_payment_intent_once(p_id,p_request_hash,p_first_block,'{"pilot":"commercial_v1"}'::jsonb);
end $$;
revoke all on function public.json_validate_reserve_pilot_intent(text,text,text) from public,anon,authenticated;
grant execute on function public.json_validate_reserve_pilot_intent(text,text,text) to service_role;

create or replace function public.json_validate_pilot_health()
returns jsonb language sql stable security invoker set search_path=pg_catalog,json_validate as $$
 select jsonb_build_object('limit',10,'reserved',count(*),'remaining',greatest(0,10-count(*)))
 from json_validate.payment_intents where payload->>'pilot'='commercial_v1'
$$;
revoke all on function public.json_validate_pilot_health() from public,anon,authenticated;
grant execute on function public.json_validate_pilot_health() to service_role;

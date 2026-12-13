-- Distinguish the single reservation winner from replaying callers.
-- Only the winner may submit an authorization to a facilitator.
create or replace function public.json_validate_reserve_payment_intent_once(
  p_id text, p_request_hash text, p_first_block text, p_payload jsonb default '{}'::jsonb
)
returns jsonb language plpgsql security invoker
set search_path=pg_catalog,json_validate as $$
declare
  v_created boolean;
  v_intent jsonb;
begin
  insert into json_validate.payment_intents(id,request_hash,first_block,payload)
  values(p_id,p_request_hash,p_first_block,coalesce(p_payload,'{}'::jsonb))
  on conflict(id) do nothing;
  v_created:=found;
  select jsonb_strip_nulls(jsonb_build_object(
    'id',id,'requestHash',request_hash,'firstBlock',first_block,'txHash',tx_hash
  )) into v_intent from json_validate.payment_intents where id=p_id;
  if v_intent is null then
    raise exception 'PAYMENT_INTENT_NOT_FOUND' using errcode='P0002';
  end if;
  if v_intent->>'requestHash' is distinct from p_request_hash then
    raise exception 'PAYMENT_INTENT_CONFLICT' using errcode='23505';
  end if;
  return jsonb_build_object('created',v_created,'record',v_intent);
end $$;
revoke all on function public.json_validate_reserve_payment_intent_once(text,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.json_validate_reserve_payment_intent_once(text,text,text,jsonb) to service_role;

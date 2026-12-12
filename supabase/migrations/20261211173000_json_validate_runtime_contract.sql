-- Read paths for the JSON Validate x402 runtime. Server only.
create or replace function public.json_validate_get_intent(p_id text)
returns jsonb language sql stable security invoker set search_path=pg_catalog,json_validate as $$
 select jsonb_strip_nulls(jsonb_build_object('id',id,'requestHash',request_hash,'firstBlock',first_block,'txHash',tx_hash))
 from json_validate.payment_intents where id=p_id
$$;
create or replace function public.json_validate_get_settlement(p_tx_hash text)
returns jsonb language sql stable security invoker set search_path=pg_catalog,json_validate as $$
 select record || jsonb_build_object('state',state) from json_validate.settlements where tx_hash=lower(p_tx_hash)
$$;
create or replace function public.json_validate_get_receipt(p_receipt_id text)
returns jsonb language sql stable security invoker set search_path=pg_catalog,json_validate as $$
 select record from json_validate.receipts where receipt_id=p_receipt_id
$$;
create or replace function public.json_validate_get_result(p_job_id text)
returns jsonb language sql stable security invoker set search_path=pg_catalog,json_validate as $$
 select record from json_validate.execution_results where job_id=p_job_id
$$;

-- Invoke only after the server has independently verified the chain receipt.
-- Claim and commit occur in the same transaction, so a failure leaves no partial delivery.
create or replace function public.json_validate_commit_verified_delivery(
 p_settlement jsonb,p_receipt jsonb,p_revenue jsonb,p_job jsonb,p_result jsonb,p_outbox jsonb
)
returns boolean language plpgsql security invoker set search_path=pg_catalog,json_validate as $$
declare
 v_tx text:=lower(p_settlement->>'txHash');
 v_id text:=p_settlement->>'settlementId';
 v_bound text;
 v_claim jsonb;
 k text;
begin
 if v_tx is null or v_tx !~ '^0x[0-9a-f]{64}$' or v_id is null
    or p_settlement->>'serviceId' is distinct from 'gxeon_json_validate_v1'
    or p_settlement->>'network' is distinct from 'eip155:8453'
    or p_settlement->>'amountAtomic' is distinct from '10000'
    or p_settlement->>'state' is distinct from 'DELIVERED'
    or p_revenue->>'status' is distinct from 'SETTLED'
    or p_revenue->>'rail' is distinct from 'x402'
    or p_revenue->>'asset' is distinct from 'USDC'
    or p_receipt->>'currency' is distinct from 'USDC'
    or p_receipt->>'paymentRail' is distinct from 'x402'
    or p_settlement->>'payer' is null or p_settlement->>'recipient' is null
    or p_settlement->>'asset' is null or p_settlement->>'blockNumber' is null
    or p_receipt->>'receiptId' is null or p_job->>'jobId' is null
    or p_receipt->>'resultHash' is null or p_receipt->>'evidenceHash' is null
    or p_outbox->>'eventType' is distinct from 'json_validate.delivery.completed'
    or p_outbox->>'idempotencyKey' is distinct from ('json_validate:'||v_tx)
 then raise exception 'VERIFIED_DELIVERY_INVALID' using errcode='22023'; end if;
 foreach k in array array['serviceId','network','amountAtomic','txHash'] loop
   if p_receipt->>k is distinct from p_settlement->>k or p_revenue->>k is distinct from p_settlement->>k
   then raise exception 'VERIFIED_DELIVERY_MISMATCH' using errcode='23514'; end if;
 end loop;
 if p_receipt->>'buyer' is distinct from p_settlement->>'payer'
    or p_revenue->>'buyer' is distinct from p_settlement->>'payer'
    or p_receipt->>'settlementId' is distinct from v_id
    or p_receipt->>'receiptId' is distinct from p_settlement->>'receiptId'
    or p_receipt->>'receiptId' is distinct from p_revenue->>'receiptId'
    or p_job->>'jobId' is distinct from p_settlement->>'jobId'
    or p_job->>'jobId' is distinct from p_receipt->>'jobId'
    or p_job->>'jobId' is distinct from p_result->>'jobId'
    or p_job->>'jobId' is distinct from p_revenue->>'jobId'
    or p_job->>'serviceId' is distinct from p_settlement->>'serviceId'
    or p_result->>'serviceId' is distinct from p_settlement->>'serviceId'
    or p_receipt->>'blockNumber' is distinct from p_settlement->>'blockNumber'
    or p_result->>'state' is distinct from 'COMPLETED'
    or p_job->>'state' is distinct from 'COMPLETED'
 then raise exception 'VERIFIED_DELIVERY_MISMATCH' using errcode='23514'; end if;
 select tx_hash into v_bound from json_validate.payment_intents where id=v_id for update;
 if v_bound is distinct from v_tx then
   raise exception 'VERIFIED_DELIVERY_UNBOUND' using errcode='23514';
 end if;
 v_claim:=json_validate.claim_settlement(v_tx,v_id,p_settlement);
 foreach k in array array['txHash','settlementId','network','payer','recipient','asset','amountAtomic','serviceId','quantity','blockNumber'] loop
   if v_claim->'record'->>k is distinct from p_settlement->>k then
     raise exception 'VERIFIED_SETTLEMENT_CONFLICT' using errcode='23514';
   end if;
 end loop;
 return json_validate.commit_delivery(p_settlement,p_receipt,p_revenue,p_job,p_result,p_outbox);
end $$;

revoke all on function public.json_validate_get_intent(text), public.json_validate_get_settlement(text), public.json_validate_get_receipt(text), public.json_validate_get_result(text), public.json_validate_commit_verified_delivery(jsonb,jsonb,jsonb,jsonb,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.json_validate_get_intent(text), public.json_validate_get_settlement(text), public.json_validate_get_receipt(text), public.json_validate_get_result(text), public.json_validate_commit_verified_delivery(jsonb,jsonb,jsonb,jsonb,jsonb,jsonb) to service_role;

-- Health is only true when the entire server runtime RPC contract exists.
create or replace function public.json_validate_runtime_health()
returns jsonb language sql stable security invoker set search_path=pg_catalog,json_validate as $$
 select jsonb_build_object(
    'database','postgresql',
    'schemaVersion','20261211173000',
    'reservationAvailable',to_regprocedure('public.json_validate_reserve_payment_intent_once(text,text,text,jsonb)') is not null,
    'runtimeAvailable',not exists (
      select 1 from unnest(array[
        'public.json_validate_get_intent(text)',
        'public.json_validate_get_settlement(text)',
        'public.json_validate_get_receipt(text)',
        'public.json_validate_get_result(text)',
        'public.json_validate_commit_verified_delivery(jsonb,jsonb,jsonb,jsonb,jsonb,jsonb)'
      ]) as signature
      where to_regprocedure(signature) is null
      or not coalesce(has_function_privilege(current_user,to_regprocedure(signature),'EXECUTE'),false)
    ),
    'rlsEnabled',(select count(*)=9 from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='json_validate' and c.relkind='r' and c.relrowsecurity)
 )
$$;
revoke all on function public.json_validate_runtime_health() from public,anon,authenticated;
grant execute on function public.json_validate_runtime_health() to service_role;

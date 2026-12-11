-- Server-only evidence export for the existing Cash Engine. No financial writes.
-- Local linkage is not Cash Engine acceptance or a second independent chain verification.
create or replace function public.json_validate_cash_evidence(p_limit integer default 50,p_after text default '')
returns jsonb language sql stable security invoker set search_path=pg_catalog,json_validate as $$
 with page as (
  select m.revenue_id,m.tx_hash,m.receipt_id,m.amount_atomic,m.created_at,m.record as revenue,
   s.record as settlement,r.record as receipt,j.record as execution,e.status as outbox_status,
   coalesce(s.state='DELIVERED'
     and m.record->>'status'='SETTLED' and m.record->>'rail'='x402'
     and m.record->>'asset'='USDC' and m.record->>'network'='eip155:8453'
     and m.record->>'serviceId'='gxeon_json_validate_v1'
     and s.record->>'receiptId'=m.receipt_id and r.tx_hash=m.tx_hash
     and r.record->>'amountAtomic'=m.amount_atomic::text
     and s.record->>'amountAtomic'=m.amount_atomic::text
     and m.record->>'jobId'=r.job_id and j.job_id=r.job_id
     and j.record->>'state'='COMPLETED'
     and r.record->>'evidenceHash' ~ '^[0-9a-f]{64}$'
     and r.record->>'resultHash' ~ '^[0-9a-f]{64}$'
     and e.payload->>'txHash'=m.tx_hash
     and e.payload->>'receiptId'=m.receipt_id
     and e.payload->>'revenueId'=m.revenue_id
     and e.event_type='json_validate.delivery.completed',false) as locally_linked
  from json_validate.machine_revenue m
  left join json_validate.settlements s on s.tx_hash=m.tx_hash
  left join json_validate.receipts r on r.receipt_id=m.receipt_id
  left join json_validate.execution_results j on j.job_id=r.job_id
  left join json_validate.outbox_events e on e.idempotency_key='json_validate:'||m.tx_hash
  where m.revenue_id > coalesce(p_after,'')
  order by m.revenue_id
  limit least(100,greatest(1,coalesce(p_limit,50)))
 )
 select jsonb_build_object(
  'serviceId','gxeon_json_validate_v1',
  'source','json_validate_postgresql',
  'cashEngineAcceptance','NOT_VERIFIED',
  'nextCursor',max(revenue_id),
  'records',coalesce(jsonb_agg(jsonb_build_object(
   'revenueId',revenue_id,'txHash',tx_hash,'receiptId',receipt_id,
   'amountAtomic',amount_atomic::text,'createdAt',created_at,
   'network',revenue->>'network','jobId',revenue->>'jobId',
   'settlementId',settlement->>'settlementId','blockNumber',settlement->'blockNumber',
   'recipient',settlement->>'recipient','buyer',revenue->>'buyer',
   'resultHash',receipt->>'resultHash','evidenceHash',receipt->>'evidenceHash',
   'locallyLinked',locally_linked,'outboxStatus',outbox_status
  ) order by revenue_id),'[]'::jsonb))
 ) from page
$$;
revoke all on function public.json_validate_cash_evidence(integer,text) from public,anon,authenticated;
grant execute on function public.json_validate_cash_evidence(integer,text) to service_role;

-- Read-only evidence for Cash Engine reconciliation. No revenue is created by this query.
-- A complete local record is not independent on-chain proof or Cash Engine acceptance.
with evidence as (
 select m.revenue_id,m.tx_hash,m.receipt_id,m.amount_atomic,
   coalesce(
     s.state='DELIVERED'
     and m.record->>'status'='SETTLED'
     and m.record->>'rail'='x402'
     and m.record->>'asset'='USDC'
     and m.record->>'network'='eip155:8453'
     and m.record->>'serviceId'='gxeon_json_validate_v1'
     and s.record->>'receiptId'=m.receipt_id
     and r.tx_hash=m.tx_hash
     and r.record->>'amountAtomic'=m.amount_atomic::text
     and s.record->>'amountAtomic'=m.amount_atomic::text
     and m.record->>'jobId'=r.job_id
     and j.job_id=r.job_id
     and j.record->>'state'='COMPLETED'
     and r.record->>'evidenceHash' ~ '^[0-9a-f]{64}$'
     and r.record->>'resultHash' ~ '^[0-9a-f]{64}$'
     and e.payload->>'txHash'=m.tx_hash
     and e.payload->>'receiptId'=m.receipt_id
     and e.payload->>'revenueId'=m.revenue_id
     and e.event_type='json_validate.delivery.completed',false) as local_evidence_complete,
   e.status as outbox_status
 from json_validate.machine_revenue m
 left join json_validate.settlements s on s.tx_hash=m.tx_hash
 left join json_validate.receipts r on r.receipt_id=m.receipt_id
 left join json_validate.execution_results j on j.job_id=r.job_id
 left join json_validate.outbox_events e on e.idempotency_key='json_validate:'||m.tx_hash
)
select count(*) as recorded_revenues,
 count(*) filter(where local_evidence_complete) as locally_linked_revenues,
 count(*) filter(where not local_evidence_complete) as evidence_gaps,
 coalesce(sum(amount_atomic) filter(where local_evidence_complete),0)/1000000 as locally_linked_usdc,
 count(*) filter(where local_evidence_complete and outbox_status is not null) as linked_outbox_events
from evidence;

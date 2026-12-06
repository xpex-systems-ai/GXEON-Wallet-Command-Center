alter table json_validate.settlements add column if not exists lease_until timestamptz, add column if not exists attempts integer not null default 0 check (attempts >= 0);
create or replace function json_validate.commit_delivery(p_settlement jsonb,p_receipt jsonb,p_revenue jsonb,p_job jsonb,p_result jsonb,p_outbox jsonb)
returns boolean language plpgsql set search_path=pg_catalog,json_validate as $$
declare v_tx text:=lower(p_settlement->>'txHash'); declare v_payer text:=lower(p_revenue->>'buyer'); declare v_amount numeric(78,0):=(p_revenue->>'amountAtomic')::numeric; declare v_receipt_id text:=p_receipt->>'receiptId'; declare v_job_id text:=p_job->>'jobId'; declare v_revenue_id text:=p_revenue->>'revenueId'; declare v_existing jsonb;
begin
 if v_tx is null or v_tx='' or lower(coalesce(p_receipt->>'txHash',''))<>v_tx or lower(coalesce(p_revenue->>'txHash',''))<>v_tx or coalesce(p_receipt->>'jobId','')<>v_job_id or coalesce(p_result->>'jobId','')<>v_job_id or coalesce(p_receipt->>'settlementId','')<>coalesce(p_settlement->>'settlementId','') or coalesce(p_revenue->>'receiptId','')<>v_receipt_id or v_amount<0 then raise exception 'DELIVERY_PAYLOAD_INCONSISTENT' using errcode='22023'; end if;
 select to_jsonb(s) into v_existing from json_validate.settlements s where s.tx_hash=v_tx for update;
 if v_existing is null then raise exception 'SETTLEMENT_NOT_CLAIMED' using errcode='P0002'; end if;
 if v_existing->>'state'='DELIVERED' then return false; end if;
 if v_existing->>'state' not in ('CLAIMED','EXECUTING') then raise exception 'SETTLEMENT_NOT_DELIVERABLE' using errcode='55000'; end if;
 if v_existing->>'settlement_id'<>coalesce(p_settlement->>'settlementId','') or lower(coalesce(v_existing->'record'->>'payer',''))<>v_payer or coalesce(v_existing->'record'->>'amountAtomic','')<>(p_revenue->>'amountAtomic') or lower(coalesce(v_existing->'record'->>'serviceId',''))<>lower(coalesce(p_revenue->>'serviceId','')) then raise exception 'SETTLEMENT_DELIVERY_MISMATCH' using errcode='23514'; end if;
 insert into json_validate.jobs(job_id,record) values(v_job_id,p_job);
 insert into json_validate.execution_results(job_id,record) values(v_job_id,p_result);
 insert into json_validate.receipts(receipt_id,tx_hash,job_id,record) values(v_receipt_id,v_tx,v_job_id,p_receipt);
 insert into json_validate.machine_revenue(revenue_id,tx_hash,receipt_id,amount_atomic,record) values(v_revenue_id,v_tx,v_receipt_id,v_amount,p_revenue);
 insert into json_validate.machine_customers(payer_address,jobs_purchased,total_atomic,services_used) values(v_payer,1,v_amount,array[p_revenue->>'serviceId'])
 on conflict(payer_address) do update set jobs_purchased=json_validate.machine_customers.jobs_purchased+1,total_atomic=json_validate.machine_customers.total_atomic+excluded.total_atomic,services_used=(select array(select distinct x from unnest(json_validate.machine_customers.services_used || excluded.services_used) x)),last_purchase_at=now();
 update json_validate.settlements set state='DELIVERED',record=p_settlement || jsonb_build_object('state','DELIVERED','receiptId',v_receipt_id,'jobId',v_job_id),lease_until=null,updated_at=now() where tx_hash=v_tx;
 insert into json_validate.outbox_events(event_id,idempotency_key,event_type,payload) values(p_outbox->>'eventId',p_outbox->>'idempotencyKey',coalesce(p_outbox->>'eventType','json_validate.delivery.completed'),coalesce(p_outbox->'payload','{}'::jsonb));
 return true;
end $$;
create or replace function json_validate.recover_pending_deliveries(p_limit integer default 50)
returns setof json_validate.settlements language sql set search_path=pg_catalog,json_validate as $$
 update json_validate.settlements set state='EXECUTING',attempts=attempts+1,lease_until=now()+interval '60 seconds',updated_at=now()
 where tx_hash in (select tx_hash from json_validate.settlements where state in ('CLAIMED','EXECUTING') and (lease_until is null or lease_until<=now()) order by claimed_at for update skip locked limit greatest(1,least(p_limit,200))) returning *
$$;
create or replace function json_validate.recover_pending_outbox(p_limit integer default 50)
returns setof json_validate.outbox_events language sql set search_path=pg_catalog,json_validate as $$
 update json_validate.outbox_events set status='PROCESSING',attempts=attempts+1,lease_until=now()+interval '60 seconds',updated_at=now()
 where event_id in (select event_id from json_validate.outbox_events where (status='PENDING' and available_at<=now()) or (status='PROCESSING' and lease_until<=now()) order by created_at for update skip locked limit greatest(1,least(p_limit,200))) returning *
$$;
create or replace function public.json_validate_recover_pending_deliveries(p_limit integer default 50)
returns setof json_validate.settlements language sql security invoker set search_path=pg_catalog,public,json_validate as $$ select * from json_validate.recover_pending_deliveries(p_limit) $$;
revoke all on function public.json_validate_recover_pending_deliveries(integer) from public,anon,authenticated;
grant execute on function public.json_validate_recover_pending_deliveries(integer) to service_role;

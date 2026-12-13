create schema if not exists json_validate;
revoke all on schema json_validate from public, anon, authenticated;

create table if not exists json_validate.payment_intents (
  id text primary key,
  request_hash text not null,
  first_block text not null,
  tx_hash text unique,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists json_validate.settlements (
  tx_hash text primary key,
  settlement_id text not null unique,
  state text not null check (state in ('DETECTED','VERIFYING','VERIFIED','CLAIMED','EXECUTING','DELIVERED','FAILED','REFUNDED')),
  record jsonb not null,
  claimed_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists json_validate.jobs (
  job_id text primary key,
  record jsonb not null,
  created_at timestamptz not null default now()
);
create table if not exists json_validate.execution_results (
  job_id text primary key references json_validate.jobs(job_id) on delete restrict,
  record jsonb not null,
  created_at timestamptz not null default now()
);
create table if not exists json_validate.receipts (
  receipt_id text primary key,
  tx_hash text not null unique references json_validate.settlements(tx_hash) on delete restrict,
  job_id text not null unique references json_validate.jobs(job_id) on delete restrict,
  record jsonb not null,
  created_at timestamptz not null default now()
);
create table if not exists json_validate.machine_revenue (
  revenue_id text primary key,
  tx_hash text not null unique references json_validate.settlements(tx_hash) on delete restrict,
  receipt_id text not null unique references json_validate.receipts(receipt_id) on delete restrict,
  amount_atomic numeric(78,0) not null check (amount_atomic >= 0),
  record jsonb not null,
  created_at timestamptz not null default now()
);
create table if not exists json_validate.machine_customers (
  payer_address text primary key,
  jobs_purchased bigint not null default 0 check (jobs_purchased >= 0),
  total_atomic numeric(78,0) not null default 0 check (total_atomic >= 0),
  services_used text[] not null default '{}',
  first_purchase_at timestamptz not null default now(),
  last_purchase_at timestamptz not null default now()
);
create table if not exists json_validate.outbox_events (
  event_id text primary key,
  idempotency_key text not null unique,
  event_type text not null,
  payload jsonb not null,
  status text not null default 'PENDING' check (status in ('PENDING','PROCESSING','DELIVERED','FAILED')),
  attempts integer not null default 0 check (attempts >= 0),
  available_at timestamptz not null default now(),
  lease_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists outbox_pending_idx on json_validate.outbox_events(status, available_at);
create table if not exists json_validate.security_events (
  id bigint generated always as identity primary key,
  event_type text not null check (event_type in ('replaysBlocked','invalidPaymentsBlocked','circuitBreakerEvents','paymentChallenges')),
  reference text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create or replace function json_validate.reserve_payment_intent(p_id text,p_request_hash text,p_first_block text,p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql set search_path=pg_catalog,json_validate as $$
declare v_row jsonb;
begin
  insert into json_validate.payment_intents(id,request_hash,first_block,payload)
  values(p_id,p_request_hash,p_first_block,coalesce(p_payload,'{}'::jsonb))
  on conflict(id) do nothing;
  select to_jsonb(t) into v_row from json_validate.payment_intents t where t.id=p_id;
  if v_row->>'request_hash' <> p_request_hash then raise exception 'PAYMENT_INTENT_CONFLICT' using errcode='23505'; end if;
  return v_row;
end $$;

create or replace function json_validate.bind_verified_transaction(p_id text,p_tx_hash text)
returns jsonb language plpgsql set search_path=pg_catalog,json_validate as $$
declare v_row jsonb;
begin
  update json_validate.payment_intents set tx_hash=lower(p_tx_hash),updated_at=now()
  where id=p_id and (tx_hash is null or tx_hash=lower(p_tx_hash));
  if not found then
    select to_jsonb(t) into v_row from json_validate.payment_intents t where t.id=p_id;
    if v_row is null then raise exception 'PAYMENT_INTENT_NOT_FOUND' using errcode='P0002'; end if;
    raise exception 'PAYMENT_INTENT_TX_CONFLICT' using errcode='23505';
  end if;
  select to_jsonb(t) into v_row from json_validate.payment_intents t where t.id=p_id;
  return v_row;
end $$;

create or replace function json_validate.claim_settlement(p_tx_hash text,p_settlement_id text,p_record jsonb)
returns jsonb language plpgsql set search_path=pg_catalog,json_validate as $$
declare v_row jsonb; v_claimed boolean:=false;
begin
  insert into json_validate.settlements(tx_hash,settlement_id,state,record)
  values(lower(p_tx_hash),p_settlement_id,'CLAIMED',p_record || jsonb_build_object('state','CLAIMED','claimedAt',now()))
  on conflict(tx_hash) do nothing;
  v_claimed:=found;
  select to_jsonb(t) into v_row from json_validate.settlements t where t.tx_hash=lower(p_tx_hash);
  if v_row->>'settlement_id' <> p_settlement_id then raise exception 'SETTLEMENT_ID_CONFLICT' using errcode='23505'; end if;
  return jsonb_build_object('claimed',v_claimed,'record',v_row->'record');
end $$;

create or replace function json_validate.commit_delivery(p_settlement jsonb,p_receipt jsonb,p_revenue jsonb,p_job jsonb,p_result jsonb,p_outbox jsonb)
returns boolean language plpgsql set search_path=pg_catalog,json_validate as $$
declare v_tx text:=lower(p_settlement->>'txHash');
declare v_payer text:=lower(p_revenue->>'buyer');
declare v_amount numeric(78,0):=(p_revenue->>'amountAtomic')::numeric;
declare v_receipt_id text:=p_receipt->>'receiptId';
declare v_job_id text:=p_job->>'jobId';
declare v_revenue_id text:=p_revenue->>'revenueId';
declare v_existing jsonb;
begin
  select to_jsonb(s) into v_existing from json_validate.settlements s where s.tx_hash=v_tx for update;
  if v_existing is null then raise exception 'SETTLEMENT_NOT_CLAIMED' using errcode='P0002'; end if;
  if v_existing->>'state'='DELIVERED' then return false; end if;
  if v_existing->>'settlement_id' <> (p_settlement->>'settlementId') then raise exception 'SETTLEMENT_ID_CONFLICT' using errcode='23505'; end if;
  insert into json_validate.jobs(job_id,record) values(v_job_id,p_job);
  insert into json_validate.execution_results(job_id,record) values(v_job_id,p_result);
  insert into json_validate.receipts(receipt_id,tx_hash,job_id,record) values(v_receipt_id,v_tx,v_job_id,p_receipt);
  insert into json_validate.machine_revenue(revenue_id,tx_hash,receipt_id,amount_atomic,record) values(v_revenue_id,v_tx,v_receipt_id,v_amount,p_revenue);
  insert into json_validate.machine_customers(payer_address,jobs_purchased,total_atomic,services_used)
  values(v_payer,1,v_amount,array[p_revenue->>'serviceId'])
  on conflict(payer_address) do update set
    jobs_purchased=json_validate.machine_customers.jobs_purchased+1,
    total_atomic=json_validate.machine_customers.total_atomic+excluded.total_atomic,
    services_used=(select array(select distinct x from unnest(json_validate.machine_customers.services_used || excluded.services_used) x)),
    last_purchase_at=now();
  update json_validate.settlements set state='DELIVERED',record=p_settlement || jsonb_build_object('state','DELIVERED','receiptId',v_receipt_id,'jobId',v_job_id),updated_at=now() where tx_hash=v_tx;
  insert into json_validate.outbox_events(event_id,idempotency_key,event_type,payload)
  values(p_outbox->>'eventId',p_outbox->>'idempotencyKey',coalesce(p_outbox->>'eventType','json_validate.delivery.completed'),coalesce(p_outbox->'payload','{}'::jsonb));
  return true;
end $$;

create or replace function json_validate.recover_pending_outbox(p_limit integer default 50)
returns setof json_validate.outbox_events language sql set search_path=pg_catalog,json_validate as $$
  update json_validate.outbox_events set status='PROCESSING',attempts=attempts+1,lease_until=now()+interval '60 seconds',updated_at=now()
  where event_id in (
    select event_id from json_validate.outbox_events where status='PENDING' and available_at<=now()
    order by created_at for update skip locked limit greatest(1,least(p_limit,200))
  ) returning *
$$;
create or replace function json_validate.record_security_event(p_type text,p_reference text default null,p_metadata jsonb default '{}'::jsonb)
returns void language sql set search_path=pg_catalog,json_validate as $$
  insert into json_validate.security_events(event_type,reference,metadata) values(p_type,p_reference,coalesce(p_metadata,'{}'::jsonb))
$$;

revoke all on all tables in schema json_validate from public,anon,authenticated;
revoke all on all functions in schema json_validate from public,anon,authenticated;

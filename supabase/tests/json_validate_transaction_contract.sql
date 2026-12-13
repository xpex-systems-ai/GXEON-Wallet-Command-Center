-- Synthetic acceptance test. Run ONLY on the isolated json-validate-preview database.
-- The caller must explicitly set the session variable:
-- SET gxeon.synthetic_preview_test = 'on';
-- No facilitator, chain, wallet, real transaction, or external consumer is invoked.
BEGIN;
DO $test$
DECLARE
  prefix text := 'synthetic_' || gen_random_uuid()::text;
  intent_id text := prefix || '_intent';
  tx1 text := prefix || '_tx1';
  tx2 text := prefix || '_tx2';
  sid1 text := prefix || '_settlement1';
  sid2 text := prefix || '_settlement2';
  payer text := prefix || '_buyer';
  s1 jsonb;
  s2 jsonb;
  r1 jsonb;
  r2 jsonb;
  rev1 jsonb;
  rev2 jsonb;
  j1 jsonb;
  j2 jsonb;
  out1 jsonb;
  out2 jsonb;
  x jsonb;
BEGIN
  IF current_setting('gxeon.synthetic_preview_test', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'EXPLICIT_PREVIEW_TEST_OPT_IN_REQUIRED';
  END IF;

  -- Reservation must keep the original first block and reject request changes.
  x := json_validate.reserve_payment_intent(intent_id, 'request-a', '100', '{}'::jsonb);
  x := json_validate.reserve_payment_intent(intent_id, 'request-a', '101', '{}'::jsonb);
  IF x->>'first_block' IS DISTINCT FROM '100' THEN
    RAISE EXCEPTION 'RESERVATION_NOT_IDEMPOTENT';
  END IF;
  BEGIN
    PERFORM json_validate.reserve_payment_intent(intent_id, 'request-b', '100', '{}'::jsonb);
    RAISE EXCEPTION 'CONFLICT_NOT_REJECTED';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  PERFORM json_validate.bind_verified_transaction(intent_id, tx1);
  PERFORM json_validate.bind_verified_transaction(intent_id, tx1);
  BEGIN
    PERFORM json_validate.bind_verified_transaction(intent_id, tx2);
    RAISE EXCEPTION 'REBIND_NOT_REJECTED';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  s1 := jsonb_build_object('txHash', tx1, 'settlementId', sid1, 'payer', payer,
    'recipient', prefix || '_merchant', 'network', 'synthetic', 'asset', 'synthetic',
    'amountAtomic', '10000', 'serviceId', 'gxeon_json_validate_v1', 'state', 'DELIVERED');
  s2 := s1 || jsonb_build_object('txHash', tx2, 'settlementId', sid2);
  r1 := jsonb_build_object('txHash', tx1, 'settlementId', sid1, 'jobId', prefix || '_job1',
    'receiptId', prefix || '_receipt1', 'buyer', payer, 'amountAtomic', '10000');
  r2 := r1 || jsonb_build_object('txHash', tx2, 'settlementId', sid2,
    'jobId', prefix || '_job2', 'receiptId', prefix || '_receipt2');
  rev1 := jsonb_build_object('txHash', tx1, 'revenueId', prefix || '_rev1',
    'receiptId', prefix || '_receipt1', 'buyer', payer, 'amountAtomic', '10000',
    'serviceId', 'gxeon_json_validate_v1', 'status', 'SETTLED');
  rev2 := rev1 || jsonb_build_object('txHash', tx2, 'revenueId', prefix || '_rev2',
    'receiptId', prefix || '_receipt2');
  j1 := jsonb_build_object('jobId', prefix || '_job1');
  j2 := jsonb_build_object('jobId', prefix || '_job2');
  out1 := jsonb_build_object('eventId', prefix || '_event1', 'idempotencyKey', prefix || '_idem1',
    'eventType', 'synthetic.test', 'payload', jsonb_build_object('synthetic', true));
  out2 := out1; -- intentionally collide on the last write of the delivery transaction

  x := json_validate.claim_settlement(tx1, sid1, s1);
  IF (x->>'claimed')::boolean IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'FIRST_CLAIM_FAILED';
  END IF;
  x := json_validate.claim_settlement(tx1, sid1, s1);
  IF (x->>'claimed')::boolean IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'DUPLICATE_CLAIM';
  END IF;
  IF json_validate.commit_delivery(s1, r1, rev1, j1, j1, out1) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'FIRST_DELIVERY_FAILED';
  END IF;
  IF json_validate.commit_delivery(s1, r1, rev1, j1, j1, out1) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'DUPLICATE_DELIVERY';
  END IF;

  -- A duplicate event must roll back all previous writes in this delivery.
  PERFORM json_validate.claim_settlement(tx2, sid2, s2);
  BEGIN
    PERFORM json_validate.commit_delivery(s2, r2, rev2, j2, j2, out2);
    RAISE EXCEPTION 'EXPECTED_OUTBOX_CONFLICT_NOT_RAISED';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM json_validate.jobs WHERE job_id = prefix || '_job2')
     OR EXISTS (SELECT 1 FROM json_validate.execution_results WHERE job_id = prefix || '_job2')
     OR EXISTS (SELECT 1 FROM json_validate.receipts WHERE tx_hash = tx2)
     OR EXISTS (SELECT 1 FROM json_validate.machine_revenue WHERE tx_hash = tx2)
     OR (SELECT state FROM json_validate.settlements WHERE tx_hash = tx2) IS DISTINCT FROM 'CLAIMED'
  THEN RAISE EXCEPTION 'PARTIAL_DELIVERY_SURVIVED'; END IF;
  IF (SELECT jobs_purchased FROM json_validate.machine_customers WHERE payer_address = payer) IS DISTINCT FROM 1::bigint
     OR (SELECT total_atomic FROM json_validate.machine_customers WHERE payer_address = payer) IS DISTINCT FROM 10000::numeric
  THEN RAISE EXCEPTION 'CUSTOMER_TOTAL_INCONSISTENT'; END IF;

  -- Recovery with a new event for the second verified fixture must succeed.
  out2 := out1 || jsonb_build_object('eventId', prefix || '_event2', 'idempotencyKey', prefix || '_idem2');
  IF json_validate.commit_delivery(s2, r2, rev2, j2, j2, out2) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'RECOVERY_DELIVERY_FAILED';
  END IF;
  IF (SELECT count(*) FROM json_validate.machine_revenue WHERE tx_hash IN (tx1, tx2)) <> 2
     OR (SELECT total_atomic FROM json_validate.machine_customers WHERE payer_address = payer) IS DISTINCT FROM 20000::numeric
  THEN RAISE EXCEPTION 'RECOVERY_TOTAL_INCONSISTENT'; END IF;
  RAISE NOTICE 'PASS: reservation, binding, duplicate claim/delivery, atomic rollback and recovery (synthetic)';
END
$test$;
ROLLBACK;
-- This sequential SQL test does NOT establish concurrency, chain finality, HTTP
-- behavior, Cash Engine consumption, or commercial readiness.

-- Exercise the exact verified-delivery RPC used by the HTTP middleware.
BEGIN;
DO $runtime$
DECLARE
  prefix text := 'synthetic_runtime_' || gen_random_uuid()::text;
  tx text := '0x'||repeat('ab',32);
  payer text := '0x'||repeat('11',20);
  recipient text := '0x'||repeat('22',20);
  service text := 'gxeon_json_validate_v1';
  jid text := prefix||'_job';
  rid text := prefix||'_receipt';
  s jsonb;
  r jsonb;
  rev jsonb;
  j jsonb;
  res jsonb;
  e jsonb;
  x jsonb;
BEGIN
  IF current_setting('gxeon.synthetic_preview_test',true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'EXPLICIT_PREVIEW_TEST_OPT_IN_REQUIRED';
  END IF;
  x := public.json_validate_runtime_health();
  IF x->>'runtimeAvailable' IS DISTINCT FROM 'true' OR x->>'schemaVersion' IS DISTINCT FROM '20261211183000' THEN
    RAISE EXCEPTION 'RUNTIME_CONTRACT_NOT_READY';
  END IF;
  IF public.json_validate_get_intent(prefix) IS NOT NULL THEN RAISE EXCEPTION 'UNEXPECTED_EXISTING_INTENT'; END IF;
  x := public.json_validate_reserve_payment_intent_once(prefix,'synthetic_hash','100','{}');
  IF x->>'created' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'RESERVATION_FAILED'; END IF;
  s := jsonb_build_object('txHash',tx,'settlementId',prefix,'network','eip155:8453','payer',payer,'recipient',recipient,'asset','synthetic_asset','amountAtomic','1000','serviceId',service,'state','DELIVERED','quantity',1,'blockNumber',100,'jobId',jid,'receiptId',rid);
  r := jsonb_build_object('txHash',tx,'settlementId',prefix,'network','eip155:8453','buyer',payer,'amountAtomic','1000','serviceId',service,'jobId',jid,'receiptId',rid,'blockNumber',100,'currency','USDC','paymentRail','x402','resultHash',repeat('a',64),'evidenceHash',repeat('b',64));
  rev := jsonb_build_object('txHash',tx,'network','eip155:8453','buyer',payer,'amountAtomic','1000','serviceId',service,'jobId',jid,'receiptId',rid,'revenueId',prefix||'_revenue','status','SETTLED','rail','x402','asset','USDC');
  j := jsonb_build_object('jobId',jid,'serviceId',service,'state','COMPLETED');
  res := j || jsonb_build_object('results',jsonb_build_array(jsonb_build_object('valid',true)));
  e := jsonb_build_object('eventId',prefix||'_event','idempotencyKey','json_validate:'||tx,'eventType','json_validate.delivery.completed','payload',jsonb_build_object('synthetic',true,'txHash',tx,'receiptId',rid,'revenueId',prefix||'_revenue'));
  BEGIN
    PERFORM public.json_validate_commit_verified_delivery(s,r,rev,j,res,e);
    RAISE EXCEPTION 'UNBOUND_PAYMENT_ACCEPTED';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  PERFORM public.json_validate_bind_verified_transaction(prefix,tx);
  IF public.json_validate_get_intent(prefix)->>'txHash' IS DISTINCT FROM tx THEN RAISE EXCEPTION 'INTENT_READ_FAILED'; END IF;
  BEGIN
    PERFORM public.json_validate_commit_verified_delivery(s||jsonb_build_object('amountAtomic','10000'),r||jsonb_build_object('amountAtomic','10000'),rev||jsonb_build_object('amountAtomic','10000'),j,res,e);
    RAISE EXCEPTION 'STALE_PRICE_ACCEPTED';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  IF public.json_validate_commit_verified_delivery(s,r,rev,j,res,e) IS DISTINCT FROM true THEN RAISE EXCEPTION 'COMMIT_FAILED'; END IF;
  IF public.json_validate_commit_verified_delivery(s,r,rev,j,res,e) IS DISTINCT FROM false THEN RAISE EXCEPTION 'REPLAY_DUPLICATED'; END IF;
  IF public.json_validate_get_settlement(tx)->>'state' IS DISTINCT FROM 'DELIVERED' OR public.json_validate_get_receipt(rid) IS DISTINCT FROM r OR public.json_validate_get_result(jid) IS DISTINCT FROM res THEN RAISE EXCEPTION 'REPLAY_READ_FAILED'; END IF;
  IF (SELECT count(*) FROM json_validate.machine_revenue WHERE tx_hash=tx) <> 1 OR (SELECT count(*) FROM json_validate.outbox_events WHERE idempotency_key='json_validate:'||tx) <> 1 THEN RAISE EXCEPTION 'REVENUE_OR_OUTBOX_DUPLICATED'; END IF;
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(public.json_validate_cash_evidence(100,'')->'records') AS record WHERE record->>'revenueId'=prefix||'_revenue' AND record->>'locallyLinked'='true') THEN
    RAISE EXCEPTION 'CASH_EVIDENCE_LINK_MISSING';
  END IF;
  RAISE NOTICE 'PASS: runtime verified-delivery RPC, unbound rejection, replay read, one revenue and outbox (synthetic)';
END
$runtime$;
ROLLBACK;

-- Synthetic pilot capacity test: transaction rolls back, no actual payments.
BEGIN;
DO $pilot$
DECLARE p text := 'synthetic_pilot_'||gen_random_uuid()::text; i integer; x jsonb;
BEGIN
 IF current_setting('gxeon.synthetic_preview_test',true) IS DISTINCT FROM 'on' THEN RAISE EXCEPTION 'EXPLICIT_PREVIEW_TEST_OPT_IN_REQUIRED'; END IF;
 IF (public.json_validate_pilot_health()->>'reserved')::int <> 0 THEN RAISE EXCEPTION 'PILOT_TEST_REQUIRES_EMPTY_PILOT'; END IF;
 FOR i IN 1..10 LOOP
   x:=public.json_validate_reserve_pilot_intent(p||i,'hash'||i,'100');
   IF x->>'created' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'PILOT_RESERVATION_FAILED'; END IF;
 END LOOP;
 x:=public.json_validate_reserve_pilot_intent(p||1,'hash1','200');
 IF x->>'created' IS DISTINCT FROM 'false' OR x->'record'->>'firstBlock' IS DISTINCT FROM '100' THEN RAISE EXCEPTION 'PILOT_REPLAY_FAILED'; END IF;
 BEGIN
   PERFORM public.json_validate_reserve_pilot_intent(p||11,'hash11','100');
   RAISE EXCEPTION 'PILOT_LIMIT_BYPASSED';
 EXCEPTION WHEN raise_exception THEN
   IF SQLERRM <> 'PILOT_LIMIT_REACHED' THEN RAISE; END IF;
 END;
 IF public.json_validate_pilot_health()->>'remaining' IS DISTINCT FROM '0' THEN RAISE EXCEPTION 'PILOT_CAPACITY_INCORRECT'; END IF;
 RAISE NOTICE 'PASS: ten reserved, eleventh rejected, existing replay preserved';
END $pilot$;
ROLLBACK;

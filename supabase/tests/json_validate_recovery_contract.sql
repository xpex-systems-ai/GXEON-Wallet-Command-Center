-- Mission 012C: disposable recovery contract, NOT a production migration.
-- A claim commits uncertainty BEFORE any external submission. Recovery never grants
-- another dispatch. SQL cannot fence an external call already in flight.
-- The reconciler role is synthetic; a real independent proof verifier is required.
DO $guard$ BEGIN
 IF current_database() <> 'json_validate_ci' OR current_setting('gxeon.synthetic_preview_test',true) IS DISTINCT FROM 'on' THEN
   RAISE EXCEPTION 'DISPOSABLE_CI_DATABASE_REQUIRED';
 END IF;
END $guard$;
BEGIN;
\ir json_validate_recovery_setup.sql
-- Fixtures simulate existing reservations; no real payment or historical import.
INSERT INTO gxeon_recovery_ci.intent(id,request_hash,state) VALUES
 (repeat('a',64),repeat('b',64),'RESERVED'),
 (repeat('c',64),repeat('b',64),'QUARANTINED_HISTORICAL'),
 (repeat('d',64),repeat('b',64),'RESERVED'),
 (repeat('e',64),repeat('b',64),'RESERVED');
DO $test$
DECLARE a text:=repeat('a',64); h text:=repeat('b',64); old_claim jsonb; fresh jsonb; other jsonb;
BEGIN
 SET LOCAL ROLE service_role;
 old_claim:=gxeon_recovery_ci.claim(a,h);
 IF old_claim->>'dispatch' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'FIRST_CLAIM_FAILED'; END IF;
 BEGIN
  PERFORM gxeon_recovery_ci.claim(a,h); RAISE EXCEPTION 'SECOND_ACTIVE_CLAIM_ACCEPTED';
 EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
 BEGIN
  PERFORM gxeon_recovery_ci.claim(a,repeat('f',64)); RAISE EXCEPTION 'WRONG_REQUEST_ACCEPTED';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 BEGIN
  PERFORM gxeon_recovery_ci.claim(repeat('c',64),h); RAISE EXCEPTION 'HISTORICAL_CLAIM_ACCEPTED';
 EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
 BEGIN
  PERFORM gxeon_recovery_ci.confirm_synthetic(a,1,(old_claim->>'token')::uuid,repeat('1',64),repeat('2',64));
  RAISE EXCEPTION 'WORKER_SELF_APPROVAL_ACCEPTED';
 EXCEPTION WHEN insufficient_privilege THEN NULL; END;
 -- Simulate a lost worker: even after its lease expires, dispatch stays forbidden.
 PERFORM pg_sleep(3.1);
 SET LOCAL ROLE gxeon_recovery_reconciler;
 BEGIN
  PERFORM gxeon_recovery_ci.confirm_synthetic(a,1,(old_claim->>'token')::uuid,repeat('1',64),repeat('2',64));
  RAISE EXCEPTION 'EXPIRED_LEASE_ACCEPTED';
 EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
 SET LOCAL ROLE service_role;
 fresh:=gxeon_recovery_ci.claim(a,h);
 IF fresh->>'dispatch' IS DISTINCT FROM 'false' OR fresh->>'epoch' IS DISTINCT FROM '2' THEN RAISE EXCEPTION 'RETRY_DISPATCH_OR_EPOCH_INVALID'; END IF;
 SET LOCAL ROLE gxeon_recovery_reconciler;
 BEGIN
  PERFORM gxeon_recovery_ci.confirm_synthetic(a,1,(old_claim->>'token')::uuid,repeat('1',64),repeat('2',64));
  RAISE EXCEPTION 'STALE_WORKER_ACCEPTED';
 EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
 BEGIN
  PERFORM gxeon_recovery_ci.confirm_synthetic(a,2,(old_claim->>'token')::uuid,repeat('1',64),repeat('2',64));
  RAISE EXCEPTION 'WRONG_TOKEN_ACCEPTED';
 EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
 BEGIN
  PERFORM gxeon_recovery_ci.confirm_synthetic(a,2,(fresh->>'token')::uuid,repeat('1',64),'not-proof');
  RAISE EXCEPTION 'MALFORMED_PROOF_ACCEPTED';
 EXCEPTION WHEN invalid_parameter_value THEN NULL; END;
 PERFORM gxeon_recovery_ci.confirm_synthetic(a,2,(fresh->>'token')::uuid,repeat('1',64),repeat('2',64));
 PERFORM gxeon_recovery_ci.confirm_synthetic(a,2,(fresh->>'token')::uuid,repeat('1',64),repeat('2',64));
 BEGIN
  PERFORM gxeon_recovery_ci.confirm_synthetic(a,2,(fresh->>'token')::uuid,repeat('1',64),repeat('f',64));
  RAISE EXCEPTION 'SETTLED_PROOF_REPLACED';
 EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
 SET LOCAL ROLE service_role;
 BEGIN
  PERFORM gxeon_recovery_ci.claim(a,h); RAISE EXCEPTION 'SETTLED_REDISPATCH_ACCEPTED';
 EXCEPTION WHEN object_not_in_prerequisite_state THEN NULL; END;
 other:=gxeon_recovery_ci.claim(repeat('d',64),h);
 SET LOCAL ROLE gxeon_recovery_reconciler;
 BEGIN
  PERFORM gxeon_recovery_ci.confirm_synthetic(repeat('d',64),1,(other->>'token')::uuid,repeat('1',64),repeat('2',64));
  RAISE EXCEPTION 'DUPLICATE_EVENT_ACCEPTED';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 RESET ROLE;
 -- Force an outbox conflict to demonstrate rollback of the settlement update.
 INSERT INTO gxeon_recovery_ci.outbox VALUES(repeat('e',64),'EXECUTION_READY',repeat('3',64));
 SET LOCAL ROLE service_role;
 other:=gxeon_recovery_ci.claim(repeat('e',64),h);
 SET LOCAL ROLE gxeon_recovery_reconciler;
 BEGIN
  PERFORM gxeon_recovery_ci.confirm_synthetic(repeat('e',64),1,(other->>'token')::uuid,repeat('4',64),repeat('2',64));
  RAISE EXCEPTION 'OUTBOX_CONFLICT_ACCEPTED';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 RESET ROLE;
 IF (SELECT count(*) FROM gxeon_recovery_ci.outbox WHERE authorization_id=a)<>1
 OR (SELECT state FROM gxeon_recovery_ci.intent WHERE id=a)<>'SETTLED_VERIFIED'
 OR EXISTS(SELECT 1 FROM gxeon_recovery_ci.intent WHERE id IN (repeat('d',64),repeat('e',64)) AND (state<>'SETTLEMENT_UNKNOWN' OR event_id IS NOT NULL))
 THEN RAISE EXCEPTION 'ATOMIC_RECOVERY_ASSERTION_FAILED'; END IF;
END $test$;
ROLLBACK;
-- All schema, roles and synthetic rows are rolled back. No hosted DB writes.

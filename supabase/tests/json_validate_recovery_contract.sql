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
CREATE ROLE gxeon_recovery_executor NOLOGIN NOINHERIT NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
CREATE ROLE gxeon_recovery_reconciler NOLOGIN NOINHERIT NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
CREATE SCHEMA gxeon_recovery_ci;
REVOKE ALL ON SCHEMA gxeon_recovery_ci FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE, CREATE ON SCHEMA gxeon_recovery_ci TO gxeon_recovery_executor;
GRANT USAGE ON SCHEMA gxeon_recovery_ci TO service_role,gxeon_recovery_reconciler;
CREATE TABLE gxeon_recovery_ci.intent (
 id text PRIMARY KEY CHECK(length(id)=64 AND id ~ '^[0-9a-f]{64}$'),
 request_hash text NOT NULL CHECK(length(request_hash)=64 AND request_hash ~ '^[0-9a-f]{64}$'),
 state text NOT NULL DEFAULT 'RESERVED' CHECK(state IN ('RESERVED','SETTLEMENT_UNKNOWN','SETTLED_VERIFIED','QUARANTINED_HISTORICAL')),
 epoch bigint NOT NULL DEFAULT 0 CHECK(epoch>=0),
 lease_token uuid,
 lease_until timestamptz,
 event_id text UNIQUE CHECK(length(event_id)=64 AND event_id ~ '^[0-9a-f]{64}$'),
 proof_hash text CHECK(length(proof_hash)=64 AND proof_hash ~ '^[0-9a-f]{64}$'),
 CHECK ((state='SETTLED_VERIFIED')=(event_id IS NOT NULL AND proof_hash IS NOT NULL)),
 CHECK ((state='SETTLEMENT_UNKNOWN')=(lease_token IS NOT NULL AND lease_until IS NOT NULL)),
 CHECK ((lease_token IS NULL)=(lease_until IS NULL)),
 CHECK ((event_id IS NULL)=(proof_hash IS NULL))
);
CREATE TABLE gxeon_recovery_ci.outbox (
 authorization_id text PRIMARY KEY REFERENCES gxeon_recovery_ci.intent(id),
 event_type text NOT NULL CHECK(event_type='EXECUTION_READY'),
 event_id text NOT NULL UNIQUE
);
ALTER TABLE gxeon_recovery_ci.intent ENABLE ROW LEVEL SECURITY;
ALTER TABLE gxeon_recovery_ci.outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA gxeon_recovery_ci FROM PUBLIC,anon,authenticated,service_role,gxeon_recovery_reconciler;
GRANT SELECT,UPDATE(state,epoch,lease_token,lease_until,event_id,proof_hash) ON gxeon_recovery_ci.intent TO gxeon_recovery_executor;
GRANT INSERT ON gxeon_recovery_ci.outbox TO gxeon_recovery_executor;
CREATE POLICY intent_executor ON gxeon_recovery_ci.intent TO gxeon_recovery_executor USING(true) WITH CHECK(true);
CREATE POLICY outbox_executor ON gxeon_recovery_ci.outbox FOR INSERT TO gxeon_recovery_executor WITH CHECK(true);

CREATE FUNCTION gxeon_recovery_ci.claim(p_id text,p_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE r gxeon_recovery_ci.intent%ROWTYPE; dispatch boolean; now_at timestamptz;
BEGIN
 SELECT * INTO STRICT r FROM gxeon_recovery_ci.intent WHERE id=p_id FOR UPDATE;
 IF r.request_hash IS DISTINCT FROM p_hash THEN RAISE EXCEPTION 'REQUEST_CONFLICT' USING ERRCODE='23505'; END IF;
 IF r.state IN ('SETTLED_VERIFIED','QUARANTINED_HISTORICAL') THEN RAISE EXCEPTION 'RECOVERY_NOT_ELIGIBLE' USING ERRCODE='55000'; END IF;
 now_at:=clock_timestamp();
 IF r.lease_until>now_at THEN RAISE EXCEPTION 'LEASE_ACTIVE' USING ERRCODE='55000'; END IF;
 dispatch:=r.state='RESERVED';
 UPDATE gxeon_recovery_ci.intent SET state='SETTLEMENT_UNKNOWN',epoch=epoch+1,
   lease_token=gen_random_uuid(),lease_until=now_at+interval '3 seconds'
   WHERE id=p_id RETURNING * INTO r;
 RETURN jsonb_build_object('epoch',r.epoch,'token',r.lease_token,'dispatch',dispatch);
END $fn$;

CREATE FUNCTION gxeon_recovery_ci.confirm_synthetic(p_id text,p_epoch bigint,p_token uuid,p_event text,p_proof text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE r gxeon_recovery_ci.intent%ROWTYPE;
BEGIN
 SELECT * INTO STRICT r FROM gxeon_recovery_ci.intent WHERE id=p_id FOR UPDATE;
 IF r.state='SETTLED_VERIFIED' AND r.event_id IS NOT DISTINCT FROM p_event AND r.proof_hash IS NOT DISTINCT FROM p_proof THEN RETURN; END IF;
 IF r.state<>'SETTLEMENT_UNKNOWN' OR r.epoch IS DISTINCT FROM p_epoch OR r.lease_token IS DISTINCT FROM p_token
   OR r.lease_until<=clock_timestamp() THEN RAISE EXCEPTION 'FENCE_REJECTED' USING ERRCODE='55000'; END IF;
 IF p_event IS NULL OR p_proof IS NULL OR length(p_event)<>64 OR length(p_proof)<>64
   OR p_event !~ '^[0-9a-f]{64}$' OR p_proof !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'INVALID_SYNTHETIC_PROOF' USING ERRCODE='22023'; END IF;
 UPDATE gxeon_recovery_ci.intent SET state='SETTLED_VERIFIED',event_id=p_event,proof_hash=p_proof,lease_token=NULL,lease_until=NULL WHERE id=p_id;
 INSERT INTO gxeon_recovery_ci.outbox VALUES(p_id,'EXECUTION_READY',p_event);
END $fn$;
ALTER FUNCTION gxeon_recovery_ci.claim(text,text) OWNER TO gxeon_recovery_executor;
ALTER FUNCTION gxeon_recovery_ci.confirm_synthetic(text,bigint,uuid,text,text) OWNER TO gxeon_recovery_executor;
REVOKE CREATE ON SCHEMA gxeon_recovery_ci FROM gxeon_recovery_executor;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA gxeon_recovery_ci FROM PUBLIC,anon,authenticated,service_role,gxeon_recovery_reconciler;
GRANT EXECUTE ON FUNCTION gxeon_recovery_ci.claim(text,text) TO service_role;
GRANT EXECUTE ON FUNCTION gxeon_recovery_ci.confirm_synthetic(text,bigint,uuid,text,text) TO gxeon_recovery_reconciler;
DO $acl$ BEGIN
 IF pg_has_role('service_role','gxeon_recovery_reconciler','MEMBER')
 OR pg_has_role('service_role','gxeon_recovery_executor','MEMBER')
 OR has_function_privilege('service_role','gxeon_recovery_ci.confirm_synthetic(text,bigint,uuid,text,text)','EXECUTE')
 OR has_function_privilege('gxeon_recovery_reconciler','gxeon_recovery_ci.claim(text,text)','EXECUTE')
 OR has_function_privilege('anon','gxeon_recovery_ci.claim(text,text)','EXECUTE')
 OR has_function_privilege('authenticated','gxeon_recovery_ci.confirm_synthetic(text,bigint,uuid,text,text)','EXECUTE')
 OR has_any_column_privilege('service_role','gxeon_recovery_ci.intent','SELECT,INSERT,UPDATE')
 OR has_table_privilege('gxeon_recovery_reconciler','gxeon_recovery_ci.outbox','INSERT,UPDATE,DELETE,TRUNCATE')
 THEN RAISE EXCEPTION 'RECOVERY_ACL_INVALID'; END IF;
END $acl$;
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

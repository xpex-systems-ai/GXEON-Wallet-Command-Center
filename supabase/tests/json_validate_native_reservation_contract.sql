-- Mission 014: integrated native reservation contract. Disposable CI ONLY.
-- No historical import, external submission, real proof, or hosted migration.
DO $guard$ BEGIN
 IF current_database() <> 'json_validate_ci' OR current_setting('gxeon.synthetic_preview_test',true) IS DISTINCT FROM 'on' THEN
   RAISE EXCEPTION 'DISPOSABLE_CI_DATABASE_REQUIRED';
 END IF;
END $guard$;
BEGIN;
\ir json_validate_recovery_setup.sql

CREATE TABLE gxeon_recovery_ci.ownership (
 id text PRIMARY KEY REFERENCES gxeon_recovery_ci.intent(id),
 chain_id bigint NOT NULL CHECK(chain_id=8453),
 asset text NOT NULL CHECK(asset='0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'),
 payer text NOT NULL CHECK(payer ~ '^0x[0-9a-f]{40}$' AND length(payer)=42),
 nonce text NOT NULL CHECK(nonce ~ '^0x[0-9a-f]{64}$' AND length(nonce)=66),
 route text NOT NULL CHECK(route IN ('legacy_json','legacy_csv','postgres_json_pilot')),
 UNIQUE(chain_id,asset,payer,nonce),
 CHECK(id=encode(sha256(convert_to('gxeon-auth-v2:'||chain_id::text||':'||asset||':'||payer||':'||nonce,'UTF8')),'hex'))
);
ALTER TABLE gxeon_recovery_ci.ownership ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON gxeon_recovery_ci.ownership FROM PUBLIC,anon,authenticated,service_role,gxeon_recovery_reconciler;
GRANT SELECT,INSERT ON gxeon_recovery_ci.ownership TO gxeon_recovery_executor;
GRANT INSERT(id,request_hash) ON gxeon_recovery_ci.intent TO gxeon_recovery_executor;
CREATE POLICY ownership_executor ON gxeon_recovery_ci.ownership TO gxeon_recovery_executor USING(true) WITH CHECK(true);

CREATE FUNCTION gxeon_recovery_ci.reserve_native(p_payer text,p_nonce text,p_route text,p_hash text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE a_id text; created boolean; owner_row gxeon_recovery_ci.ownership%ROWTYPE;
 r gxeon_recovery_ci.intent%ROWTYPE;
BEGIN
 IF p_payer IS NULL OR p_nonce IS NULL OR p_route IS NULL OR p_hash IS NULL
 OR length(p_payer)<>42 OR p_payer !~ '^0x[0-9a-f]{40}$'
 OR length(p_nonce)<>66 OR p_nonce !~ '^0x[0-9a-f]{64}$'
 OR p_route NOT IN ('legacy_json','legacy_csv','postgres_json_pilot')
 OR length(p_hash)<>64 OR p_hash !~ '^[0-9a-f]{64}$'
 THEN RAISE EXCEPTION 'INVALID_NATIVE_RESERVATION' USING ERRCODE='22023'; END IF;
 a_id:=encode(sha256(convert_to('gxeon-auth-v2:8453:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913:'||p_payer||':'||p_nonce,'UTF8')),'hex');
 INSERT INTO gxeon_recovery_ci.intent(id,request_hash) VALUES(a_id,p_hash) ON CONFLICT(id) DO NOTHING;
 created:=FOUND;
 SELECT * INTO STRICT r FROM gxeon_recovery_ci.intent WHERE id=a_id FOR UPDATE;
 IF r.request_hash IS DISTINCT FROM p_hash THEN RAISE EXCEPTION 'NATIVE_REQUEST_CONFLICT' USING ERRCODE='23505'; END IF;
 IF created THEN
   INSERT INTO gxeon_recovery_ci.ownership VALUES(a_id,8453,'0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',p_payer,p_nonce,p_route);
 ELSE
   SELECT * INTO owner_row FROM gxeon_recovery_ci.ownership WHERE id=a_id;
   IF NOT FOUND THEN RAISE EXCEPTION 'NATIVE_OWNER_MISSING' USING ERRCODE='55000'; END IF;
   IF owner_row.route IS DISTINCT FROM p_route OR owner_row.payer IS DISTINCT FROM p_payer OR owner_row.nonce IS DISTINCT FROM p_nonce THEN
     RAISE EXCEPTION 'NATIVE_ROUTE_CONFLICT' USING ERRCODE='23505';
   END IF;
 END IF;
 RETURN jsonb_build_object('id',a_id,'created',created,'state',r.state);
END $fn$;
GRANT CREATE ON SCHEMA gxeon_recovery_ci TO gxeon_recovery_executor;
ALTER FUNCTION gxeon_recovery_ci.reserve_native(text,text,text,text) OWNER TO gxeon_recovery_executor;
REVOKE CREATE ON SCHEMA gxeon_recovery_ci FROM gxeon_recovery_executor;
REVOKE ALL ON FUNCTION gxeon_recovery_ci.reserve_native(text,text,text,text) FROM PUBLIC,anon,authenticated,service_role,gxeon_recovery_reconciler;
GRANT EXECUTE ON FUNCTION gxeon_recovery_ci.reserve_native(text,text,text,text) TO service_role;
-- Service-role is a trusted gateway in this lab, not a per-route credential.
-- No new production privileges are granted.

DO $acl$ BEGIN
 IF has_any_column_privilege('service_role','gxeon_recovery_ci.ownership','SELECT,INSERT,UPDATE,REFERENCES')
 OR has_table_privilege('service_role','gxeon_recovery_ci.ownership','DELETE,TRUNCATE')
 OR has_function_privilege('anon','gxeon_recovery_ci.reserve_native(text,text,text,text)','EXECUTE')
 OR has_function_privilege('authenticated','gxeon_recovery_ci.reserve_native(text,text,text,text)','EXECUTE')
 OR has_function_privilege('gxeon_recovery_reconciler','gxeon_recovery_ci.reserve_native(text,text,text,text)','EXECUTE')
 THEN RAISE EXCEPTION 'NATIVE_ACL_INVALID'; END IF;
END $acl$;

SET LOCAL ROLE service_role;
DO $test$
DECLARE payer text:='0x'||repeat('cd',20); nonce text:='0x'||repeat('ef',32);
 a jsonb; b jsonb; c jsonb;
BEGIN
 a:=gxeon_recovery_ci.reserve_native(payer,nonce,'postgres_json_pilot',repeat('b',64));
 b:=gxeon_recovery_ci.reserve_native(payer,nonce,'postgres_json_pilot',repeat('b',64));
 IF a->>'created'<>'true' OR b->>'created'<>'false' OR a->>'id' IS DISTINCT FROM b->>'id' THEN RAISE EXCEPTION 'NATIVE_RETRY_MISMATCH'; END IF;
 BEGIN
   PERFORM gxeon_recovery_ci.reserve_native(payer,nonce,'legacy_csv',repeat('b',64));
   RAISE EXCEPTION 'NATIVE_CROSS_ROUTE_ACCEPTED';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 BEGIN
   PERFORM gxeon_recovery_ci.reserve_native(payer,nonce,'postgres_json_pilot',repeat('c',64));
   RAISE EXCEPTION 'NATIVE_CHANGED_REQUEST_ACCEPTED';
 EXCEPTION WHEN unique_violation THEN NULL; END;
 c:=gxeon_recovery_ci.claim(a->>'id',repeat('b',64));
 IF c->>'dispatch'<>'true' THEN RAISE EXCEPTION 'NATIVE_INITIAL_DISPATCH_MISSING'; END IF;
 BEGIN
   PERFORM gxeon_recovery_ci.claim(a->>'id',repeat('b',64));
   RAISE EXCEPTION 'NATIVE_ACTIVE_LEASE_BYPASSED';
 EXCEPTION WHEN SQLSTATE '55000' THEN NULL; END;
END $test$;
RESET ROLE;
-- Simulate failure of the ownership write; the reservation must roll back too.
ALTER TABLE gxeon_recovery_ci.ownership ADD CONSTRAINT fixture_fail_owner CHECK(nonce<>'0x'||repeat('11',32));
SET LOCAL ROLE service_role;
DO $rollback$ BEGIN
 BEGIN
   PERFORM gxeon_recovery_ci.reserve_native('0x'||repeat('cd',20),'0x'||repeat('11',32),'postgres_json_pilot',repeat('d',64));
   RAISE EXCEPTION 'NATIVE_FORCED_FAILURE_MISSING';
 EXCEPTION WHEN check_violation THEN NULL; END;
END $rollback$;
RESET ROLE;
DO $assert$ BEGIN
 IF (SELECT count(*) FROM gxeon_recovery_ci.ownership)<>1 OR (SELECT count(*) FROM gxeon_recovery_ci.intent)<>1
 OR NOT EXISTS(SELECT 1 FROM gxeon_recovery_ci.intent i JOIN gxeon_recovery_ci.ownership o USING(id) WHERE i.state='SETTLEMENT_UNKNOWN' AND i.epoch=1 AND o.route='postgres_json_pilot')
 OR EXISTS(SELECT 1 FROM gxeon_recovery_ci.outbox) THEN RAISE EXCEPTION 'NATIVE_ATOMICITY_FAILED'; END IF;
END $assert$;
ROLLBACK;

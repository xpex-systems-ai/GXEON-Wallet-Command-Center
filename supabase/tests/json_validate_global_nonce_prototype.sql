-- CI-only prototype. Not a migration or a runtime RPC.
-- Current identity is SHA256(lowercase payer || ':' || lowercase nonce).
-- Scope is the existing Base USDC rail; no claim of historical coverage.
DO $$ BEGIN
  IF current_database() <> 'json_validate_ci' OR current_setting('gxeon.synthetic_preview_test',true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'DISPOSABLE_CI_DATABASE_REQUIRED';
  END IF;
END $$;
CREATE SCHEMA gxeon_nonce_ci;
REVOKE ALL ON SCHEMA gxeon_nonce_ci FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA gxeon_nonce_ci TO service_role;
CREATE TABLE gxeon_nonce_ci.ownership (
  id text PRIMARY KEY CHECK (id ~ '^[0-9a-f]{64}$'),
  owner_route text NOT NULL CHECK (owner_route IN ('legacy_json','legacy_csv','postgres_json_pilot')),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  first_block bigint NOT NULL CHECK (first_block >= 0),
  tx_hash text UNIQUE CHECK (tx_hash ~ '^0x[0-9a-f]{64}$')
);
ALTER TABLE gxeon_nonce_ci.ownership ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON gxeon_nonce_ci.ownership FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE(tx_hash) ON gxeon_nonce_ci.ownership TO service_role;
CREATE FUNCTION gxeon_nonce_ci.reserve(p_id text,p_owner text,p_hash text,p_first bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE v_created boolean; v_row gxeon_nonce_ci.ownership%ROWTYPE;
BEGIN
  INSERT INTO gxeon_nonce_ci.ownership(id,owner_route,request_hash,first_block)
  VALUES(p_id,p_owner,p_hash,p_first) ON CONFLICT(id) DO NOTHING;
  v_created:=FOUND;
  SELECT * INTO STRICT v_row FROM gxeon_nonce_ci.ownership WHERE id=p_id;
  IF v_row.owner_route IS DISTINCT FROM p_owner OR v_row.request_hash IS DISTINCT FROM p_hash THEN
    RAISE EXCEPTION 'GLOBAL_AUTHORIZATION_CONFLICT' USING ERRCODE='23505';
  END IF;
  RETURN jsonb_build_object('created',v_created,'firstBlock',v_row.first_block,'txHash',v_row.tx_hash);
END $$;
CREATE FUNCTION gxeon_nonce_ci.bind(p_id text,p_owner text,p_hash text,p_tx text)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE v_row gxeon_nonce_ci.ownership%ROWTYPE;
BEGIN
  IF p_tx IS NULL OR p_tx !~ '^0x[0-9a-f]{64}$' THEN RAISE EXCEPTION 'INVALID_TX' USING ERRCODE='22023'; END IF;
  SELECT * INTO STRICT v_row FROM gxeon_nonce_ci.ownership WHERE id=p_id FOR UPDATE;
  IF v_row.owner_route IS DISTINCT FROM p_owner OR v_row.request_hash IS DISTINCT FROM p_hash
      OR (v_row.tx_hash IS NOT NULL AND v_row.tx_hash IS DISTINCT FROM p_tx) THEN
    RAISE EXCEPTION 'GLOBAL_AUTHORIZATION_BIND_CONFLICT' USING ERRCODE='23505';
  END IF;
  UPDATE gxeon_nonce_ci.ownership SET tx_hash=p_tx WHERE id=p_id;
END $$;
REVOKE ALL ON FUNCTION gxeon_nonce_ci.reserve(text,text,text,bigint),gxeon_nonce_ci.bind(text,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION gxeon_nonce_ci.reserve(text,text,text,bigint),gxeon_nonce_ci.bind(text,text,text,text) TO service_role;
DO $$ BEGIN
  IF has_schema_privilege('anon','gxeon_nonce_ci','USAGE') OR has_schema_privilege('authenticated','gxeon_nonce_ci','USAGE')
    OR has_function_privilege('anon','gxeon_nonce_ci.reserve(text,text,text,bigint)','EXECUTE')
    OR has_function_privilege('authenticated','gxeon_nonce_ci.bind(text,text,text,text)','EXECUTE')
    OR has_column_privilege('service_role','gxeon_nonce_ci.ownership','owner_route','UPDATE') THEN
    RAISE EXCEPTION 'UNEXPECTED_PRIVILEGE';
  END IF;
END $$;
BEGIN;
SET LOCAL ROLE service_role;
DO $test$
DECLARE a text:=repeat('a',64); b text:=repeat('b',64); h text:=repeat('c',64); x text:='0x'||repeat('d',64); r jsonb;
BEGIN
  r:=gxeon_nonce_ci.reserve(a,'legacy_json',h,100);
  IF r->>'created' IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'FIRST_RESERVATION_FAILED'; END IF;
  r:=gxeon_nonce_ci.reserve(a,'legacy_json',h,200);
  IF r->>'created' IS DISTINCT FROM 'false' OR r->>'firstBlock' IS DISTINCT FROM '100' THEN RAISE EXCEPTION 'RETRY_FAILED'; END IF;
  BEGIN
    PERFORM gxeon_nonce_ci.reserve(a,'postgres_json_pilot',h,100);
    RAISE EXCEPTION 'CROSS_ROUTE_REPLAY_ACCEPTED';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  BEGIN
    PERFORM gxeon_nonce_ci.reserve(a,'legacy_json',repeat('f',64),100);
    RAISE EXCEPTION 'CONFLICTING_HASH_ACCEPTED';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  PERFORM gxeon_nonce_ci.bind(a,'legacy_json',h,x);
  PERFORM gxeon_nonce_ci.bind(a,'legacy_json',h,x);
  BEGIN
    PERFORM gxeon_nonce_ci.bind(a,'legacy_csv',h,x);
    RAISE EXCEPTION 'WRONG_OWNER_BIND_ACCEPTED';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  BEGIN
    PERFORM gxeon_nonce_ci.bind(a,'legacy_json',h,'0x'||repeat('e',64));
    RAISE EXCEPTION 'REBIND_ACCEPTED';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  PERFORM gxeon_nonce_ci.reserve(b,'legacy_csv',h,100);
  BEGIN
    PERFORM gxeon_nonce_ci.bind(b,'legacy_csv',h,x);
    RAISE EXCEPTION 'DUPLICATE_TX_ACCEPTED';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  IF (SELECT count(*) FROM gxeon_nonce_ci.ownership WHERE tx_hash=x)<>1 THEN RAISE EXCEPTION 'DUPLICATE_TX'; END IF;
END $test$;
ROLLBACK;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM gxeon_nonce_ci.ownership) THEN RAISE EXCEPTION 'FIXTURE_NOT_ROLLED_BACK'; END IF; END $$;

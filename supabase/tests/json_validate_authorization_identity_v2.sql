-- Mission 012B: disposable PostgreSQL contract, not a hosted migration.
DO $guard$ BEGIN
  IF current_database() <> 'json_validate_ci' OR current_setting('gxeon.synthetic_preview_test',true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'DISPOSABLE_CI_DATABASE_REQUIRED';
  END IF;
END $guard$;
BEGIN;
CREATE TEMP TABLE auth_identity_v2 (
  chain_id numeric NOT NULL CHECK (chain_id=trunc(chain_id) AND chain_id>0 AND chain_id<2::numeric^256),
  asset text NOT NULL CHECK (length(asset)=42 AND asset ~ '^0x[0-9a-f]{40}$'),
  payer text NOT NULL CHECK (length(payer)=42 AND payer ~ '^0x[0-9a-f]{40}$'),
  nonce text NOT NULL CHECK (length(nonce)=66 AND nonce ~ '^0x[0-9a-f]{64}$'),
  id text PRIMARY KEY,
  UNIQUE(chain_id,asset,payer,nonce),
  UNIQUE(id,chain_id),
  CHECK (id=encode(sha256(convert_to('gxeon-auth-v2:'||trunc(chain_id)::text||':'||asset||':'||payer||':'||nonce,'UTF8')),'hex'))
);
CREATE TEMP TABLE transfer_identity_v2 (
  authorization_id text PRIMARY KEY,
  chain_id numeric NOT NULL,
  tx_hash text NOT NULL CHECK (length(tx_hash)=66 AND tx_hash ~ '^0x[0-9a-f]{64}$'),
  log_index bigint NOT NULL CHECK (log_index BETWEEN 0 AND 9007199254740991),
  event_id text UNIQUE NOT NULL,
  UNIQUE(chain_id,tx_hash,log_index),
  FOREIGN KEY(authorization_id,chain_id) REFERENCES auth_identity_v2(id,chain_id),
  CHECK(event_id=encode(sha256(convert_to('gxeon-transfer-v2:'||trunc(chain_id)::text||':'||tx_hash||':'||log_index::text,'UTF8')),'hex'))
);
DO $test$
DECLARE
  a text := '0x'||repeat('ab',20);
  p text := '0x'||repeat('cd',20);
  n text := '0x'||repeat('ef',32);
  t text := '0x'||repeat('ab',32);
  id1 text := 'db598de4d5fe2b7346a1103b3318d3639c4c01d2056550ea7469abdbf770aea6';
  ev1 text := '9e82824adc4140210a7eba3d8dbed392724883b6449818b116347064c4a6f080';
  id2 text;
  id3 text;
  ev2 text;
BEGIN
  INSERT INTO auth_identity_v2 VALUES(8453,a,p,n,id1);
  INSERT INTO transfer_identity_v2 VALUES(id1,8453,t,0,ev1);
  id2:=encode(sha256(convert_to('gxeon-auth-v2:8453:'||a||':'||p||':0x'||repeat('ee',32),'UTF8')),'hex');
  id3:=encode(sha256(convert_to('gxeon-auth-v2:1:'||a||':'||p||':'||n,'UTF8')),'hex');
  INSERT INTO auth_identity_v2 VALUES(8453,a,p,'0x'||repeat('ee',32),id2),(1,a,p,n,id3);
  BEGIN
    INSERT INTO auth_identity_v2 VALUES(8453,a,p,n,id1);
    RAISE EXCEPTION 'DUPLICATE_AUTH_ACCEPTED';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  BEGIN
    INSERT INTO transfer_identity_v2 VALUES(id2,8453,t,0,ev1);
    RAISE EXCEPTION 'DUPLICATE_EVENT_ACCEPTED';
  EXCEPTION WHEN unique_violation THEN NULL; END;
  BEGIN
    INSERT INTO transfer_identity_v2 VALUES(id3,8453,t,1,encode(sha256(convert_to('gxeon-transfer-v2:8453:'||t||':1','UTF8')),'hex'));
    RAISE EXCEPTION 'CROSS_CHAIN_BIND_ACCEPTED';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
  ev2:=encode(sha256(convert_to('gxeon-transfer-v2:8453:'||t||':1','UTF8')),'hex');
  INSERT INTO transfer_identity_v2 VALUES(id2,8453,t,1,ev2);
  BEGIN
    UPDATE transfer_identity_v2 SET event_id=repeat('0',64) WHERE authorization_id=id2;
    RAISE EXCEPTION 'INVALID_EVENT_DIGEST_ACCEPTED';
  EXCEPTION WHEN check_violation THEN NULL; END;
  IF (SELECT count(*) FROM transfer_identity_v2)<>2 THEN RAISE EXCEPTION 'MULTILOG_FIXTURE_MISMATCH'; END IF;
END $test$;
ROLLBACK;
-- No claim of chain proof, immutability, runtime RPC or legacy reconciliation.

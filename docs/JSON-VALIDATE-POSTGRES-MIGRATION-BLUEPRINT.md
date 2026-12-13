# JSON Validate — PostgreSQL Migration Blueprint

Status: design/evidence only. No adapter implementation, database migration, cutover, or production approval is claimed.
Target: GitHub + Vercel + Supabase PostgreSQL. Railway is optional for asynchronous workers. GCP/Firestore is not the target architecture.

## 1. Current-code evidence (main, read-only)
- package.json: Vite/TypeScript, Vitest, Firebase SDK and @vercel/oidc; no Supabase JS dependency declared.
- src/agent-economy/store.ts defines a broad IAgentEconomyStore spanning accounts, API keys, quotes, jobs/results, ledger, evidence, opportunities, idempotency, worker leases/outbox, workers, x402 intents/settlements/receipts, machine revenue/customers, security metrics and treasury verification.
- The store factory uses MemoryAgentEconomyStore in tests. On Vercel it selects FirestoreAgentEconomyStore when WIF is configured and fails closed when durable Firestore is absent.
- Firestore provides create-if-absent, conditional commits and update-time preconditions. A SQL replacement must preserve these semantics; read-then-write is not equivalent.
- commitX402Delivery conditionally writes settlement, receipt, revenue, job, result and customer state. PostgreSQL must commit this boundary atomically.
- recordMachineCustomerPurchase and recordSecurityEvent contain read/modify/write patterns. Concurrent SQL updates must use atomic arithmetic/upserts, not copied read-then-write logic.
- x402/types.ts defines payment intents, settlement states, receipts and revenue records.
- PR #93 remains open. Its own acceptance gates include Preview verification, paid delivery, receipt/revenue evidence, replay behavior and CSV route exclusion. An open PR description is not evidence those gates passed.

## 2. First migration boundary
Do not port the entire Agent Economy store at once. Extract the minimum JSON Validate durable contract:
1. Reserve/retrieve payment intent.
2. Bind a verified transaction hash to the intent.
3. Claim/update/retrieve settlement.
4. Atomically commit delivery: settlement, receipt, revenue, job, result and customer aggregate.
5. Retrieve receipt.
6. Persist required security events.
7. Persist Treasury verification only if the JSON Validate call graph proves it is required.

Keep Stripe credit accounts, CSV workers, opportunities, worker catalog and generic marketplace functions out of the first product adapter unless call-graph evidence proves a dependency.

## 3. Proposed private PostgreSQL schema
Use versioned SQL migrations under a dedicated private schema named json_validate. Do not expose financial tables through the Supabase Data API by default. Runtime access must be server-side and least-privilege; never expose service-role credentials in browser code.

Tables and invariants:
- payment_intents: primary key id; immutable request_hash/first_block; nullable tx_hash; unique normalized tx_hash when present.
- settlements: primary key normalized tx_hash; unique settlement_id; verified network, payer, recipient, asset, atomic amount and service; constrained state.
- jobs: primary key job_id; service, status and timestamps.
- execution_results: primary key job_id; deterministic result and result_hash.
- receipts: primary key receipt_id; unique tx_hash and unique job_id; payment references and result/evidence hashes.
- machine_revenue: primary key revenue_id; unique tx_hash and receipt_id; amount_atomic stored as integer-safe NUMERIC(78,0) or decimal string, never float.
- machine_customers: primary key normalized payer; counters/totals updated atomically.
- outbox_events: primary key event_id; unique idempotency key; payload, status, attempts and lease timestamps.
- security_events: append-only events with type, intent/payment reference, timestamp and safe metadata.
- treasury_verifications: include only if runtime dependency is confirmed.

Use foreign keys where lifecycle permits, check constraints for states/amounts, recovery indexes and timestamps. Do not store private keys, raw secrets, or unnecessary payment signatures.

## 4. Required transactional operations
### reserve_payment_intent
Insert with ON CONFLICT DO NOTHING. Return the existing row on exact duplicate. Reject reuse of an ID/nonce with a different immutable request hash or payment payload.

### bind_verified_transaction
Conditional update from an allowed state. Enforce one transaction per intent and one intent per transaction. Exact repeat is idempotent; conflicting binding is rejected.

### claim_settlement
Atomic claim keyed by normalized transaction hash. Exactly one concurrent caller wins; others receive persisted state. A 402 challenge or submitted signature alone is never settlement evidence.

### commit_delivery
One SQL transaction must verify settlement state, insert job/result/receipt/revenue, update customer aggregate atomically, mark settlement delivered and insert the Cash Engine outbox event. Any failure rolls back all writes. Retry returns the committed receipt/result and creates no second revenue row.

### recover_pending
Claim expired leases using FOR UPDATE SKIP LOCKED. Recover verified-but-undelivered settlements and pending outbox events with bounded retries. Lease expiry alone must never trigger payment resubmission or a second execution.

## 5. Regression and concurrency acceptance
Run only against a dedicated ephemeral/local Supabase stack, never production:
- 25+ concurrent reservations for one intent: one create; all others return same row.
- Same nonce with different payload/signature: conflict/replay rejected.
- Concurrent retries of same payment: one settlement claim and one delivery.
- Same tx hash with altered payer/amount/asset/network: invariant violation rejected.
- Inject failure at each delivery write: no partial receipt/revenue/job survives.
- Connection loss around commit: retry safely discovers whether transaction committed.
- Expired lease: only one recovery worker claims it.
- Outbox timeout: retry preserves same event idempotency key.
- Unique constraints prevent duplicate tx hash, receipt, job and revenue.
- USDC accounting uses atomic integer units, not floating point.
- Anonymous/authenticated browser roles cannot read or mutate financial tables.
- Full Vitest, lint, typecheck and production build.

## 6. Safe cutover sequence
1. Keep Firestore active in production during development.
2. Approve/provision an isolated Supabase project/database for Preview. Do not assume an Academy/Evidence project is suitable for Treasury.
3. Apply migrations only to the isolated database; run integration and concurrency tests.
4. Shadow-compare synthetic records only. No dual-write of real financial events before consistency is proven.
5. Verify x402 challenge and unauthenticated 402 behavior in Preview.
6. Signed-payment tests require separate explicit authorization and controlled test funding; no payment is part of this mission.
7. Prove payment -> execution -> receipt -> outbox -> Cash Engine reconciliation with an independently funded test.
8. Obtain human approval for cutover; retain Firestore rollback until migration acceptance.
9. Extract JSON Validate into its own repository only after dependency boundaries and contracts are stable.

## 7. Safety gates
- No production database/schema changes or Firestore decommissioning.
- No GCP/Vercel environment-variable changes.
- No credential creation, copying, rotation or disclosure.
- No real payment, signature, wallet operation, merge or deployment.
- No commercial-readiness claim until independently verified payment is linked to HTTP 200 delivery, GXEON receipt and Cash Engine reconciliation.

## 8. Decisions still required
- Confirm which Supabase project is approved for isolated Preview; do not assume an existing Academy/Evidence project is suitable.
- Choose pooled versus direct Postgres connection based on Vercel runtime and transaction semantics.
- Complete call-graph mapping before implementing a product-specific subset of the broad store interface.
- Define Cash Engine outbox consumer contract and idempotency key.
- Define retention for payment signatures and payer metadata.

## Mission result
This is a migration design and acceptance checklist only. It is not an implemented PostgreSQL adapter, applied database migration, passing integration suite, Treasury cutover or production approval.


## 9. Implementation staged in Preview (2026-12-06)
- Dedicated Supabase project created: `json-validate-preview` (`dujwusbdlsszfjbqifzo`), region `sa-east-1`, PostgreSQL 17, status `ACTIVE_HEALTHY`.
- Applied migrations: `20261206214137_json_validate_transactional_core`, `20261206214219_json_validate_server_rpc_gateway`, `20261206214427_json_validate_recovery_and_delivery_guards`.
- Added a product-scoped server adapter at `src/agent-economy/jsonValidatePostgres.ts`; it fails closed unless `JSON_VALIDATE_SUPABASE_URL` and `JSON_VALIDATE_SUPABASE_SECRET_KEY` exist. It uses server-only RPC calls and does not import any Firestore or production credential.
- Added unit coverage for fail-closed configuration, rejecting publishable keys, request shape and propagation of database failures.
- Added SQL migrations to the repository under `supabase/migrations/`.
- Vercel Preview-only variable `JSON_VALIDATE_SUPABASE_URL` was set for branch `feat/json-validate-postgres-migration-blueprint`. No Production variable was created or changed.
- No Supabase secret/service-role key was retrieved or exposed. The matching Preview-only `JSON_VALIDATE_SUPABASE_SECRET_KEY` still must be added securely in Vercel; until then the adapter intentionally refuses to start.
- SQL smoke test used synthetic IDs inside a transaction and rolled back. Duplicate delivery returned `false`, preventing a second receipt/revenue write. This is not a concurrent multi-instance test.
- Supabase security advisor returned no findings, but the table inspection reported RLS disabled on nine private-schema tables. The schema is not exposed to the Data API and grants deny anon/authenticated access; nevertheless, RLS should be enabled as defense in depth before acceptance. Do not enable blindly without checking service-role behavior.
- Current integration gap: the adapter is staged but is not wired into `getAgentEconomyStore` or the live JSON Validate route. Firestore remains the runtime store. No Preview deployment or CI result is claimed.

## 10. Remaining acceptance gates
1. Enable RLS on all nine `json_validate` tables; retain no policies for anon/authenticated and verify service_role bypass/access.
2. Add the Preview-only server secret in Vercel for this exact Git branch; never reuse a Production key.
3. Wire only the JSON Validate x402 call graph to this adapter behind an explicit Preview-only storage selector; preserve Firestore in Production.
4. Add true database integration tests for concurrent intent reservations, same nonce with altered payload, settlement claim races, delivery rollback injection, expired recovery leases and outbox retries.
5. Run GitHub Actions CI and inspect the Vercel Preview build. Do not run signed-payment tests without separate approval.
6. Do not claim commercial acceptance until the complete signed-payment -> delivered HTTP 2xx -> receipt -> Cash Engine reconciliation path is independently proven.

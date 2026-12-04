# Preview Isolation & Treasury Replay Hardening

Status: design/acceptance specification only. No runtime code, environment variables, cloud resources, credentials, wallet signatures, payments, merge, or deployment were changed.

Baseline inspected: PR #105 HEAD `98c173d5508f3c865107328aab3d3800adfd720b`.

## 1. Findings from the current implementation

### Vercel OIDC → Google STS → Firestore

`api/_firestoreRest.ts` currently:

- considers Firestore configured when either `FIREBASE_PROJECT_ID` or `GCP_PROJECT_ID`, plus `GCP_WIF_AUDIENCE`, are present;
- obtains a Vercel OIDC subject token with that audience;
- exchanges it at Google Security Token Service (STS);
- optionally impersonates `GCP_SERVICE_ACCOUNT_EMAIL` through IAM Credentials;
- accesses the project's default Firestore database using the resulting access token;
- exposes `healthCheck()`, but this only checks whether a read request to `/payments?pageSize=1` succeeds. It does not prove that Treasury challenge writes or reads work.

The service-account impersonation setting is optional in this implementation. If omitted, the STS token itself is used for Firestore access. The actual IAM trust condition, token claims, project ownership, database isolation, and permissions were not independently verified in this read-only run.

### Treasury challenge verifier

`src/agent-economy/x402/treasuryVerifier.ts` currently:

- generates a random 16-byte nonce and a five-minute challenge;
- authenticates the complete challenge with HMAC-SHA256;
- checks timestamp age, target wallet, exact reconstructed message, and EIP-191 signature recovery;
- reads the previously stored Treasury verification record;
- returns idempotent success for an identical previously stored challenge hash and signature;
- otherwise calls `saveTreasuryVerification(record)`.

Important gap: the prior-record read followed by save is not an atomic consume-once operation. The challenge nonce is not independently reserved/consumed in a durable atomic record. Concurrent requests or a different valid challenge can race with the read/save sequence. The current record stores the signature itself; a future replay ledger should store a signature digest rather than duplicating raw signatures.

Existing test coverage includes valid wallet connection, wrong account rejection, edited challenge rejection, and x402 money-truth gates. A dedicated nonce replay/concurrency suite was not found in the inspected Treasury tests.

## 2. Preview isolation design — do not reuse Production

Create a separate non-production trust and data boundary before enabling Treasury verification in Preview:

1. Dedicated GCP project for Preview (not the Production project).
2. Dedicated Firestore database/project and collections for Preview Treasury proof and replay records.
3. Dedicated GCP Workload Identity Federation provider or an explicitly isolated provider condition for the Preview workload.
4. Restrict trust conditions to the intended GitHub repository and exact Vercel Preview deployment context/branch. Validate the actual Vercel OIDC claims before writing the condition; do not guess claim names.
5. Dedicated Preview service account, if impersonation is used. Grant only the minimum Firestore permissions needed on the Preview database/project. Grant token-creation permission only to the narrowly scoped federated principal.
6. Separate Preview-only `GXEON_X402_BASE_PAYTO` and `GXEON_TREASURY_CHALLENGE_SECRET`; use a test wallet and test-only secret generated specifically for Preview. Never copy Production values.
7. Keep x402 execution/payment feature flags disabled during identity and persistence tests. A Treasury ownership proof must not by itself activate paid execution.
8. Confirm logs and diagnostics redact OIDC subject tokens, access tokens, private keys, signatures, challenge HMAC secrets, and full wallet/payment payloads.

Required Preview configuration inputs, to be provisioned only after approval:

- `FIREBASE_PROJECT_ID` (or `GCP_PROJECT_ID`) pointing only to the Preview project;
- `GCP_WIF_AUDIENCE` matching the Preview WIF provider;
- optional `GCP_SERVICE_ACCOUNT_EMAIL` naming only the Preview service account;
- `GXEON_X402_BASE_PAYTO` for a dedicated test wallet;
- `GXEON_TREASURY_CHALLENGE_SECRET` generated only for Preview.

Do not add production credentials or enable autonomous selling/x402 payment flags as part of this setup.

## 3. Recommended consume-once replay design

Use a durable Firestore replay document keyed by the SHA-256 challenge hash (or a domain-separated nonce hash). The verifier should validate challenge structure, HMAC, expiry, wallet address, and signature before reserving the challenge.

Suggested record fields:

- `challenge_hash`;
- `treasury_address`;
- `chain_id`;
- `signature_digest` (SHA-256 of normalized signature; do not persist raw signature in the replay ledger);
- `state`: `PENDING` or `VERIFIED`;
- `created_at`, `expires_at`, `verified_at`.

Consume/reservation must use an atomic create-if-absent operation. On conflict:
- same challenge hash + same signature digest + `VERIFIED`: return idempotent success;
- same challenge hash + same digest + `PENDING`: safely resume finalization, without creating a second proof;
- same challenge hash with a different digest: reject as replay/conflict;
- expired record: reject; cleanup must never make an expired challenge valid again.

Only after the reservation is acquired should the verifier persist the canonical Treasury verification record and transition the replay record to `VERIFIED`. The state transition must be conditional/atomic. If Firestore cannot provide the required conditional write with the current REST helper, add a transaction or precondition-based primitive before implementing the verifier. Do not approximate atomicity with a separate GET followed by POST/PATCH.

Idempotency must be scoped to one challenge. A different newly issued challenge may legitimately refresh proof only under the explicit Treasury re-verification policy; it must not be confused with replay of the same challenge.

## 4. Regression test matrix

All tests below must run against an isolated in-memory/mock Firestore adapter first. Add a separate Preview integration test only after the dedicated GCP project and IAM trust are approved.

| Case | Expected result |
|---|---|
| Correct wallet, fresh challenge, valid signature | One durable proof; replay record becomes VERIFIED |
| Wrong wallet | Reject; no replay/proof writes |
| Edited challenge text | Reject; no writes |
| Invalid HMAC | Reject; no writes |
| Invalid signature | Reject; no writes |
| Expired challenge | Reject; no writes |
| Future-issued challenge beyond allowed clock skew | Reject |
| Same challenge + same signature, sequential retry | Idempotent success; one proof |
| Same challenge + different signature | Conflict/replay rejection |
| Same challenge + same signature, concurrent requests | Exactly one reservation/proof; other request idempotent or safely resumes |
| Failure after reservation, before proof write | PENDING retained; same signature can safely resume |
| Failure after proof write, before VERIFIED transition | Retry repairs state without duplicate proof |
| Firestore unavailable | Fail closed; do not report verified |
| Wrong Preview project/audience | Identity check fails; no write |
| Preview identity can read but not write | Verification fails closed; no paid rail activation |
| Production environment untouched | Assert no Production env/config mutation in workflow |

Test assertions should count durable records and verify state transitions, not merely HTTP status codes.

## 5. Acceptance gates

### Gate A — static/configuration review
- [ ] Preview project ID is distinct from Production.
- [ ] Preview WIF audience/provider and exact trust condition are reviewed.
- [ ] Preview service account is distinct and least-privileged.
- [ ] Preview Firestore database/collection namespace is distinct.
- [ ] No Production secret or wallet value is copied.
- [ ] x402 execution/payment flags remain disabled.

### Gate B — implementation and automated tests
- [ ] Atomic replay reservation/consume primitive exists.
- [ ] Concurrent replay tests pass.
- [ ] Failure/retry state-machine tests pass.
- [ ] No raw signature or secret is emitted to logs.
- [ ] Existing Treasury connection and x402 money-truth suites pass.
- [ ] TypeScript, lint, full CI, and build pass.

### Gate C — Preview-only identity/persistence
- [ ] Read-only identity diagnostic confirms expected project and service account without printing tokens.
- [ ] Firestore read and write/read-back use only a synthetic Preview document.
- [ ] Synthetic document is removed or TTL-expired under the approved cleanup policy.
- [ ] Production project/database remains untouched.
- [ ] Treasury status remains non-paid / x402 disabled.

### Gate D — payment readiness (separate future authorization)
- [ ] JSON Validate functional synthetic tests pass.
- [ ] Challenge and replay acceptance pass.
- [ ] No payment is initiated without separate explicit operator approval.
- [ ] No production promotion, merge, or deployment without separate approval.

## 6. Scope and safety record

This document is a design and acceptance plan, not proof that GCP IAM, Firestore access, or Preview persistence currently works. No cloud project, service account, database, environment variable, wallet, payment, merge, or deployment was changed during this mission.

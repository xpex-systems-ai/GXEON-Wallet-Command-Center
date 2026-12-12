# Mission 7.8.27B — Production Authentication & Isolation Acceptance
Baseline: c13e31e1f711a52fff5ddf1b990935c515cfc38b (PR #110, draft).
Scope: existing official project dujwusbdlsszfjbqifzo, no new infrastructure, funds, credential disclosure or production promotion.

## Observed evidence
- Baseline GitHub CI #501 (48919239966) and PostgreSQL Contract #56 (48919239941): success.
- Baseline Vercel Preview dpl_9hvueLAAGJCG5PpcsFHQUXzBDUCj: READY, health GET 200.
- Production dpl_6tQwiX6x33axUwDG3H2ZP6SRmsvL: READY on legacy SHA 822e6d727110d5d06d36cf6bf8e4d5be9b493601; health GET 405, not the new binding.
- Vercel metadata: Production URL and approved ref correct; pilot explicitly false. JSON_VALIDATE_SUPABASE_SECRET_KEY exists only for migration Preview, sensitive; Production dedicated credential and Cash Evidence token absent. No secret value inspected.
- Branch deployment inventory: 72 records, 41 READY, 31 other states, no next page. This is not proof that every READY deployment has a credential; historical snapshots must be considered.
- Official DB read-only role test: runtimeAvailable, reservationAvailable, RLS true; schema 20261211183000; 10 slots, 0 reserved. 17 inspected public json_validate RPCs: zero executable by anon/authenticated.

## Implementation
New Preview code refuses JSON Validate financial execution and official health on every Preview branch, refuses Cash Evidence outside Production, and rejects construction of the privileged PostgreSQL adapter in deployed Preview even with injected fetch. Production health continues to use the narrow read-only binding; financial separate-project guard remains unchanged. No changes to other legacy capabilities or Production POST. Synthetic tests cover route dispatch, missing credential, evidence refusal, all Preview branches and adapter guard. CI is required on the new SHA.

## Acceptance gates
- Production ref / pilot false: PASS (configuration metadata).
- DB health: PASS (SQL role, not Production HTTP authentication).
- New code isolation: pending CI and runtime check.
- Credential isolation: BLOCKED. A service-role secret in Preview is not isolated by RLS or application code. Historical deployment snapshots remain; no secret removal or rotation performed.
- Production authentication: BLOCKED. Connector cannot provision/retrieve a dedicated secret API key. Do not copy the Preview key or use a publishable key. Operator must securely provision a distinct server key in Production only, then authorize retirement of Preview access after checking consumers. Verify old keys cannot authenticate; remove Preview secret configuration and confirm new Preview lacks it.
- Production deployment: NOT_VERIFIED. Stage only after credential configuration and CI, without assigning production domains, subject to approval; verify read-only health with paymentReady=false. Do not promote automatically.
- Financial acceptance: NO_GO. Treasury, Cash Engine, isolation and separately reviewed production financial adapter remain gates.

No DB writes, no payments, no key changes, no production promotion. The code gate is defense in depth, not a substitute for credential revocation.

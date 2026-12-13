# Mission 7.8.27A — Official Database Binding
Operator approval: reuse project dujwusbdlsszfjbqifzo; no new database, costs, funds or secret disclosure.
Baseline e8f93f9fd2059a62a67b293f1dc48ba511307b3d.

## Verified
- Production and migration Preview URL metadata both reference dujwusbdlsszfjbqifzo. Production pilot explicitly false. Dedicated server secret visible in metadata only for migration Preview; Production ref absent before this mission.
- Read-only transaction SET LOCAL ROLE service_role: runtimeAvailable=true, reservationAvailable=true, rlsEnabled=true, schemaVersion=20261211183000, pilotAmountAtomic=1000; pilot limit 10, reserved 0, remaining 10.
- SQL privilege inspection: anon/authenticated cannot EXECUTE the five inspected public health, evidence, reservation and delivery RPCs; service_role can.
- SQL role verification is not verification of the Vercel Production API key.

## Design decision
Reuse the official project, but do not allow simultaneous privileged Preview and Production access for financial execution. A Supabase secret grants privileged service_role access; separate key names or environment variables alone do not isolate records. Existing immutable Preview deployments may retain credentials even after environment edits.
The release candidate adds a narrow Production-only health probe on GET /x402/json-validate?health=1, with explicit official ref, exact HTTPS origin, server key, pilot explicitly false, fixed health RPC, no redirect, sanitized errors and paymentReady=false. It never invokes the financial adapter. Existing separate-project financial guard, Treasury, Cash Engine and legacy POST behavior remain unchanged. Preview continues existing migration behavior until cutover; this is NOT an isolation acceptance.

## Cutover prerequisites (not performed)
1. Review/retire privileged access in all historical Preview deployments and remove the official project secret from Preview. Use mocks and isolated CI PostgreSQL for Preview testing. Verify no remaining privileged Preview access. If key retirement/rotation is necessary, obtain explicit operator approval and preserve service continuity.
2. Confirm Production-only server credential securely in Vercel; never copy a Preview secret into Production. Pin the approved ref. Keep pilot false.
3. Approve a controlled Production deployment and verify the read-only health endpoint. A successful probe does not establish payment readiness.
4. Only after independent isolation acceptance, implement and review production-exclusive financial adapter policy. Preserve RLS, nonce fence, idempotency, recovery, Cash Evidence and Treasury gates.
5. Independent commercial acceptance remains required; no real payment or pilot enablement in this mission.

Tests added: mocked health success, wrong environment/ref/host/key, pilot not explicitly false, RPC auth failure, schema failure, network failure. CI status must be checked on final SHA. No production promotion or database mutation authorized by this record.

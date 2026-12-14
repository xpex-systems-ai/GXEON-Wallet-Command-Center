# Cash Genesis 001 — controlled buyer acceptance

Date: 2026-12-14. State: BLOCKED_FOR_PAID_RELEASE.

## Verified candidate checkpoint
- Product candidate 29274cd93723f7f3a3db02f4fab5b42d452cc083, draft PR #123, stacked on draft PR #122.
- CI 49320447688 and PostgreSQL contract 49320447992: success.
- Preview dpl_27Q2bEcuh8D4eBdt8EGTh92XbRRn, exact candidate: READY.
- GET /x402/json-validate-demo: HTTP 200, five synthetic cases passed, paymentExecuted=false.
- Evidence hash: 6e8e015e618666e04efb505e9981fee1b817e016696f0c79e54d5d8732f15730.
- GET /x402/json-validate?health=1: HTTP 503, PREVIEW_OFFLINE, OFFICIAL_DATABASE_ACCESS_DISABLED; neither database nor payment is ready in this preview.
- GET /.well-known/x402: HTTP 200, public JSON Validate route advertised; not proof of paid delivery.
- Independent review submissions on PR #122 and #123: none observed.
- Production log query for December 7: unavailable due to Hobby retention; no incident cause inferred.
- Buyer Hub candidate ab63559cf3ac5b7538e048814eb42bd25065fd49, institutional PR #63: six workflows passed; pilot inquiry only, not a paid order.

## Historical delivery recovery
A marketplace operator reported a settled 0.01 USDC test without usable delivery. External report is not independent chain verification or a reconciled receipt. Keep original transaction, request, and correspondence in the private evidence store. Do not publish credentials, payment signatures or private requests here.
1. Obtain sanitized original request body, UTC timestamp, HTTP status, response and correlation identifier from the operator.
2. Read-only independently verify chain, asset, destination, amount and transfer identity; obtain authoritative legacy intent/result/receipt records.
3. Match the existing authorization and request identity to the transfer and delivery. If ambiguity persists, quarantine; do not infer association from amount or timestamp alone.
4. Recover an existing authorized result using approved reconciliation workflow, without asking for another payment. If recovery is impossible, escalate to human operator for resolution; no automated refunds or new settlement.
5. Require independent review of the full stacked release, production storage authority and nonce migration, and test rollback/retry/replay and delivery integrity before a bounded paid pilot.
6. Once the operator approves the exact release and readiness is verified, request one marketplace-funded retest; verify HTTP 200 result, unique receipt, chain settlement, and Cash Engine reconciliation. Only then consider listing active.

## Stop conditions
No main merge, paid test, production deployment, schema mutation, signature, transaction or financial recognition is authorized by this document. No new subscription. No commercial claim based on CI or preview. An historical transfer alone does not prove delivery. The original buyer request must not be fabricated or replaced by the synthetic demo. No external registration before acceptance.

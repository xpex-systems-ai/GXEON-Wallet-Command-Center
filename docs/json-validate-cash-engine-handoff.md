# JSON Validate — commercial acceptance and Cash Engine handoff

This branch is not a commercial acceptance certificate. Real payments remain disabled in the migration Preview. Production pilot must remain disabled until the operator completes the following gates.

## Producer interface (server-to-server, read only)

`GET /x402/json-validate-cash-evidence?limit=50&after=<cursor>`

Authorization: `Bearer <JSON_VALIDATE_CASH_EVIDENCE_TOKEN>`. Store a unique high-entropy credential in the producer's server-only Vercel environment and the authorized consumer's server-side secret store. Never reuse CRON_SECRET, payment signing keys or the Supabase service key. Do not expose the token to clients, logs or URLs.

The response contains linked execution/receipt/settlement/outbox evidence, not a Cash Engine receipt. HTTP 401 means authentication failed; 400 invalid pagination; 503 source unavailable. An unavailable source must not be interpreted as zero revenue.

Use nextCursor only to traverse a single scan (revenue IDs are not guaranteed to be chronological). Start each subsequent scan from the beginning and deduplicate with canonical network + lowercase transaction hash and revenue ID. Stop on an empty page. Do not advance an incremental checkpoint by lexicographic revenue ID across scans. Recheck pending or mismatched records independently.

## Consumer acceptance (existing Cash Engine)

1. Independently verify a successful canonical/finalized Base transaction and the exact USDC token, recipient, payer and atomic amount. For the pilot the amount is 1000 atomic units.
2. Match the transaction, settlement, job, receipt and evidence/result hashes. Require locallyLinked=true and validate actual delivery/acceptance evidence. Never infer a delivery from a balance or an outbox entry.
3. Reject conflicting or duplicate transaction IDs. Persist acceptance only through the official Cash Engine's authorized reconciliation interface; never create a fictitious commercial mission or payment. Record the authoritative receipt ID and audit link.
4. Retry safely on failure without double counting. The producer response always says NOT_VERIFIED for Cash Engine acceptance until an independent authoritative consumer receipt exists; it is not proof that the consumer has run.

## Release gates

- Confirm the exact GitHub SHA has successful CI and Vercel build.
- In the existing Vercel project configure a dedicated Supabase server secret for the production target, not the Preview key. Keep JSON_VALIDATE_POSTGRES_PAYMENT_PILOT=false.
- Configure the separate Cash Engine evidence token and validate the private HTTP endpoint using an authorized consumer; do not print credentials.
- Confirm the official Cash Engine Base recipient configuration and reconciliation consumer access.
- Obtain the external buyer's public Base address and agreement to the test. Configure JSON_VALIDATE_PILOT_BUYER_ADDRESS only after confirmation.
- Stage a production-target build with the pilot disabled; verify existing endpoints and private feed, then approve the controlled pilot. Never turn on a Preview payment switch to bypass a failed production gate.
- Pilot endpoint: /x402/json-validate-pilot. Maximum ten payment authorizations at 0.001 USDC each (0.01 USDC maximum nominal total). This is a bounded acceptance test, not unrestricted commercial availability.
- Require independent purchase, successful execution, returned receipt, verified chain payment, Cash Engine acceptance, retry without duplicate charge, and a second independently authorized purchase before declaring repeated sales.

The old public route remains at its original price until outstanding authorizations are reconciled and a separate cutover is approved. Historical receipts retain their original amounts.

Historical Lumi Trades transfer is a candidate, not a reconciled receipt. No actual payment or production enablement is implied by this document.

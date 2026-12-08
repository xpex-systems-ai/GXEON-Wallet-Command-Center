# GXEON Web3 Command Center — MVP execution blueprint

Status: PROPOSAL / NOT DEPLOYED. No financial or production capability is asserted by this document.

## Goal
Evolve the existing Wallet Command Center into one B2B Web3 operations surface without breaking the existing zero-trust wallet boundary or creating a second platform.

## Existing verified repository capabilities (README)
- Firebase read/monitor control plane, local GXEON Bridge for human-verified signing.
- Agent Marketplace discovery MCP, public service catalog, prepaid credit model and authenticated utility execution path.
- JSON Validate, CSV Audit, URL Verify and API Health are described as catalog services.
- Bounty accounting distinguishes SUBMITTED from PAID; public listings are not proof of revenue.

## Proposed dashboard sections
1. Overview: service availability, verified executions, verified settlements, outstanding reconciliation, alerts.
2. Opportunity Radar: opportunities with source, status, expected value, evidence, human acceptance.
3. Agent Operations: jobs, execution state, retries, idempotency key, receipts, independent review.
4. Marketplace: discovery, pricing, service documentation and buyer onboarding.
5. Cash & Reconciliation: confirmed payment -> authorized execution -> delivery receipt -> ledger linkage; never treat an initiated checkout as paid.
6. Wallet Monitor: watch-only addresses, chain health and balances; never browser-held private keys.
7. Evidence & Audit: immutable references, reviewer identity, timestamps and export.

## Architecture contracts
- Read-only web plane; no private keys, mnemonics, signing, or broadcasting from browser/Firebase.
- Human-verified local signing via existing companion; no weakening of security invariants.
- Separate verified facts, pending, and failures. Display unavailable live data as '--'.
- Financial status derived from verified chain/payment evidence and internal reconciliation; enforce idempotency to prevent double charge.
- No autonomous payouts, investment solicitation promises, or production rollout without approval.

## Incremental implementation gates
- G0 Inventory current routes, APIs, auth, tests, deployment and open PRs; map existing modules, no duplication.
- G1 Read-only dashboard shell and navigation with real-data adapters and explicit NOT_VERIFIED placeholders.
- G2 Opportunity Radar and agent job read models with traceable evidence.
- G3 Marketplace and buyer journey with test-only execution and failure recovery.
- G4 Cash Engine reconciliation of transaction hash, authorization, execution, receipt and ledger.
- G5 Security, permission, idempotency, failure-mode and integration tests in Preview.
- G6 Human sign-off before production deployment or payment-related changes.

## First delivery acceptance criteria
- One authenticated read-only dashboard, responsive on mobile.
- Each KPI links to its supporting source record; no simulated revenue.
- Payment and execution remain distinct until verified reconciliation.
- Existing CLI/local signing boundaries and marketplace endpoints remain intact.
- Tests/build pass in Preview; any failure blocks promotion.

## Commercial validation
Pilot B2B buyers of auditable agent utilities first; explore SaaS dashboard subscriptions only after demonstrated usage and verified receipts. Forks and repository copies are technical interest signals, not evidence of investment demand.

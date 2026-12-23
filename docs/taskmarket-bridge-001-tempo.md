# TASKMARKET BRIDGE 001 — TEMPO (review branch)

Baseline: 00985104534f41a17e68348373a5c24982fdcb82 (main at audit start).
Branch: feat/taskmarket-bridge-001-tempo. Date: 2026-12-23.

## Scope and source evidence

- [Network reference](https://docs.taskmarket.dev/reference/network): Base 8453/USDC and Tempo mainnet 4217/OUSD use the same API origin. Both have six decimal places.
- [Raw REST fallback](https://docs.taskmarket.dev/reference/raw-api): task list supports chainId and every task carries its chainId. Explicit chain scoping is required for per-chain reads; network.info now lists chains.
- [Task schema](https://docs.taskmarket.dev/reference/task-schema): reward is gross, netReward is a compatibility estimate, identity/verifiedBy describe requirements, not worker credentials or eligibility.
- [Tempo reference](https://docs.taskmarket.dev/reference/tempo): published OUSD token and TaskMarket Diamond addresses.
- [Git deployment configuration](https://vercel.com/docs/project-configuration/git-configuration): exact branch rule prevents Vercel-triggered deployment from Git commits. Do not remove this rule on the review branch.

## Implementation

The opt-in Tempo read connector is independent of the existing Base adapter, scheduler, storage, UI, HTTP handlers and execution engine. It lists public open tasks and reads public details by validated ID. All requests are anonymous GETs to the fixed API origin with chainId=4217, without credentials, redirects, payment handling, or writes. It exposes amounts as exact strings and always marks funding and eligibility UNVERIFIED and execution false. It never authenticates, reserves, submits, or credits revenue. It refuses payment challenges, mixed/missing chain IDs, mismatched token/currency (if reported), non-public tasks, malformed data, conflicting duplicates and pagination errors. It does not verify escrow on chain or read TAP credentials.

The existing Base read adapter explicitly scopes per-chain requests to 8453 and requires 8453 in task payloads; otherwise it refuses to guess currency. Legacy pinned USDC and contract validation, source hashes, ledger and settlement logic are unchanged. A multi-chain network.info envelope is accepted only when its Base entry passes those same legacy validations; schema drift is a hard failure, not a fallback to another chain. The fixture now includes chainId. No new routes or automatic jobs are enabled.

## Isolated test evidence

Node v24.24.0; native node:test, synthetic HTTP responses only, global live fetch disabled. No npm install, credentials, external task reads, payments or service use during tests.

```sh
node --experimental-transform-types --test tests/synthetic/taskmarket-tempo.synthetic.mjs
```

30 passed, 0 failed, 0 skipped. Covers exact OUSD units, detail and list scoping, TAP requirement visibility without eligibility, no payment retry, malformed and oversized responses, wrong/missing chain, mixed-chain list, pagination, Base regressions and the branch-only deploy guard.

## Independent approval gate

The full Vitest suite and TypeScript compiler were unavailable in the isolated environment; native Node tests execute the TypeScript through the experimental transform, not a full typecheck. No live marketplace schema check, chain/RPC or TAP verification was performed. The current network.info entry property shape and all production endpoints still need separate read-only homologation before integration into a live radar. No assertion about eligibility for a specific task or revenue. Do not merge, deploy or initiate a financial action on this evidence.

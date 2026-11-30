# GXEON Agent Marketplace

The GXEON Agent Marketplace is a production public-discovery surface for agents that require small, metered API utility jobs. Its discovery server is available to any MCP client without authentication:

```text
https://gxeon-wallet-command-center.vercel.app/api/v1/mcp?view=public-market
```

It is published and active in the Official MCP Registry as `io.github.xpex-systems-ai/gxeon-agent-marketplace`, version `1.0.1`. A free listing submission has also been sent to mcpservers.org; directory approval is separate from the live GXEON service.

## Public discovery tools

| Tool | Purpose | Side effects |
| --- | --- | --- |
| `gxeon_list_services` | Lists available capabilities and credit costs. | None |
| `gxeon_list_credit_packs` | Lists prepaid credit packs and prices. | None |
| `gxeon_get_agent_buying_guide` | Returns the purchase and integration process. | None |

Every public tool is read-only. It never creates a checkout, charges a payment method, or exposes an API credential.

## Connect from an MCP client

Use Streamable HTTP with the endpoint above. The standard MCP handshake can be performed as follows:

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "initialize",
  "params": {
    "protocolVersion": "2025-03-26",
    "capabilities": {},
    "clientInfo": { "name": "your-agent", "version": "1.0.0" }
  }
}
```

Then call `tools/list` and one of the public tools. For example:

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "tools/call",
  "params": { "name": "gxeon_list_services", "arguments": {} }
}
```

## Capabilities and credits

The live catalog is the source of truth:

```text
GET https://gxeon-wallet-command-center.vercel.app/v1/services
GET https://gxeon-wallet-command-center.vercel.app/v1/billing/topup
```

| Capability | Price |
| --- | --- |
| JSON Validate | 2 credits per payload |
| CSV Audit | 2 credits per file |
| URL Verify | 5 credits per URL |
| API Health | 10 credits per endpoint |

The prepaid catalog begins with PICO: 2 credits for BRL 0.99. Prices, packs, and available services can change; clients should fetch the catalog rather than hard-code values.

## Purchase and execution boundary

1. Discover services and packs through the public MCP or REST catalog.
2. Create a checkout via `POST /v1/billing/topup` with `packId` and a new agent/project `name`, or authenticate with an existing GXEON key.
3. Store a newly issued GXEON API key only in a private secret store.
4. Complete Stripe Checkout with an authorized payment method.
5. Wait for provider-verified settlement.
6. Use the API key with the authenticated execution MCP at `https://gxeon-wallet-command-center.vercel.app/api/v1/mcp`.

Do not put a GXEON API key in source code, a public plugin manifest, prompts, issues, or logs.

## Money Truth

Creating a checkout is not a completed payment. Listing a pack is not a completed payment. Credits become available only after the payment provider is verified by GXEON's settlement path. Revenue must be derived from that verified settlement evidence, not from catalog views, checkout sessions, or agent jobs.

## Support and verification

- Marketplace: <https://gxeon-wallet-command-center.vercel.app/market>
- MCP docs: <https://gxeon-wallet-command-center.vercel.app/mcp>
- Registry record: <https://registry.modelcontextprotocol.io/v0.1/servers/io.github.xpex-systems-ai%2Fgxeon-agent-marketplace/versions/latest>
- Source: <https://github.com/xpex-systems-ai/GXEON-Wallet-Command-Center>


## Payment rails

Production purchase/execution currently has two active BRL rails:

- Stripe LIVE direct service checkout.
- Stripe LIVE prepaid credit packs from BRL 0.99.

The live x402 status is available at `GET /v1/payment-methods`. When enabled, the Base USDC x402 pilot exposes **only** `POST /x402/json-validate` for 0.01 USDC per call, paid to the verified treasury. CSV Audit remains a separate credit/API-key capability and is not available through this x402 launch. The receiving wallet stays non-custodial. PayAI verifies and submits the buyer's signed x402 payment, and GXEON checks the finalized Base transaction before it records delivery and revenue together.

Start with the normal task input and read the `PAYMENT-REQUIRED` header. Retry the same input with the buyer's x402 v2 `PAYMENT-SIGNATURE` header. If the API answers HTTP 202 with `status: PENDING` (`code: SETTLEMENT_PENDING`), the payment is recorded and settling: follow `Retry-After` and retry the exact same body with the exact same `PAYMENT-SIGNATURE`. Never sign a second payment for a pending request. A pending response carries no `PAYMENT-RESPONSE`, receipt or result. HTTP 503 means infrastructure is unavailable, not that a payment is pending. A payment authorization (payer + nonce) is bound to its network, token, recipient, service, amount, resource URL and canonical request hash (keys sorted recursively, so property order does not matter); reusing it for anything else returns 409 before any facilitator call. A successful response includes the result, a `receipt` with `jobId`, `txHash`, and `resultHash`, and a `PAYMENT-RESPONSE` header. Repeating a delivered request with the original input and authorization returns the same receipt.

The x402 buying guide and quote describe JSON Validate only. JSON Validate reports syntax or supported schema verification as `valid` and `errors`. The implemented schema subset is the top-level `type`, `required`, and per-property `type`; it is not full JSON Schema Draft 2020-12 conformance. The receipt's `evidenceHash` is a SHA-256 integrity digest, not a cryptographic signature. CSV Audit remains documented in the credit-based service catalog, not as an x402 endpoint.

PayAI Bazaar receives the service declaration with payment verification and settlement. Check each POST route separately after a qualifying settlement before treating that route as listed. Check Coinbase CDP discovery separately for the same endpoint, network, and payee.

### PayAI merchant account

Use the API Key ID and API Key Secret from the [PayAI merchant dashboard](https://merchant.payai.network/dashboard). When `GXEON_PAYAI_EDGE_URL` is set, save `PAYAI_API_KEY_ID` and `PAYAI_API_KEY_SECRET` in [Edge Function Secrets for xpex-evidence-portfolio](https://supabase.com/dashboard/project/hklixvnakprhejtdghns/functions/secrets). The Edge Function signs and makes the PayAI verification and settlement requests after validating the OIDC identity of the GXEON Vercel production deployment. Both PayAI values stay in Supabase.

Check `facilitatorCredentialSource` and `facilitatorAuthentication` in the x402 entry of `GET /v1/payment-methods`. With neither variable set at the active source, `wallet` uses the PayAI allowance associated with the receiving address. A valid local key pair reports `merchant_configured`; PayAI checks whether it recognizes the key on the first authenticated payment request. Set both values together to avoid pausing x402 during configuration.

To move the keys back to Vercel, add both Production secrets there, remove `GXEON_PAYAI_EDGE_URL`, and redeploy. The receiving address is the verified Base treasury in either configuration.

### x402 payment recovery and outbox (JSON Validate)

- A durable payment intent (collection `x402_payment_intents`, id = sha256(payer:nonce)) is created atomically before any PayAI verify or settle call. States: `RESERVED`, `VERIFYING`, `VERIFIED`, `SETTLING`, `SETTLED`, `FAILED`. `SETTLING` is stored before settle is called; from then on GXEON never calls settle again for that intent and recovers the transfer from the stored transaction hash or Base `AuthorizationUsed` logs.
- An unsettled intent is only declared expired once Base itself is past the authorization's `validBefore`.
- The same Firestore commit that writes settlement, receipt, revenue, job and result also writes one deterministic `outbox_jobs` event (`out_x402_<settlementId>`, `kind: X402_DELIVERY`). `listPendingOutbox` reads `status == PENDING` from Firestore.
- An event becomes `COMPLETED` only when a downstream delivery adapter returns an acknowledgement (`acknowledged: true`, an `ackId`, and the event's `outboxId` echoed as the idempotency key). **No approved downstream write contract exists in this repository, so `getApprovedX402OutboxAdapter()` returns null and events stay `PENDING`.** Wiring a Cash Engine or ledger target needs an owner-approved contract first.

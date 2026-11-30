import { createHash } from 'node:crypto';
import { createPublicClient, http, isAddress, parseAbiItem, parseEventLogs, type Address, type Hex } from 'viem';
import { base } from 'viem/chains';
import { getAgentEconomyStore } from '../store.js';
import { callPayAIFacilitator } from './payaiClient.js';
import { canonicalHash } from './canonical.js';
import type {
  X402AcceptOption, X402PaymentIdentity, X402PaymentIntent, X402PaymentPayload, X402SettlementRecord,
  X402SettlementVerification,
} from './types.js';

const authorizationUsed = parseAbiItem('event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)');
const transfer = parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 value)');
const hashPattern = /^0x[0-9a-f]{64}$/i;

export function getPaymentPayload(header: string, requirements: X402AcceptOption, resourceUrl: string): X402PaymentPayload | null {
  if (header.length > 12_000) return null;
  try {
    const packet = JSON.parse(header.startsWith('{') ? header : Buffer.from(header, 'base64').toString('utf8'));
    const accepted = packet?.accepted;
    const { authorization: auth, signature } = packet?.payload ?? {};
    if (packet?.x402Version !== 2 ||
        (packet.resource && packet.resource.url !== resourceUrl) ||
        accepted?.scheme !== requirements.scheme || accepted.network !== requirements.network ||
        accepted.amount !== requirements.amount || !sameAddress(accepted.asset, requirements.asset) ||
        !sameAddress(accepted.payTo, requirements.payTo) ||
        typeof auth?.from !== 'string' || !isAddress(auth.from) ||
        sameAddress(auth.from, requirements.payTo) || !sameAddress(auth.to, requirements.payTo) ||
        String(auth.value) !== requirements.amount ||
        typeof auth.nonce !== 'string' || !hashPattern.test(auth.nonce) ||
        !/^\d{1,12}$/.test(String(auth.validAfter)) || !/^\d{1,12}$/.test(String(auth.validBefore)) ||
        typeof signature !== 'string' || !/^0x(?:[0-9a-f]{2}){64,4096}$/i.test(signature)) {
      return null;
    }
    return {
      x402Version: 2,
      resource: { url: resourceUrl, mimeType: 'application/json' },
      accepted: requirements,
      payload: {
        signature: signature.toLowerCase(),
        authorization: {
          from: auth.from.toLowerCase(),
          to: requirements.payTo,
          value: requirements.amount,
          validAfter: String(auth.validAfter),
          validBefore: String(auth.validBefore),
          nonce: auth.nonce.toLowerCase(),
        },
      },
    };
  } catch {
    return null;
  }
}

function sameAddress(value: unknown, expected: string) {
  return typeof value === 'string' && value.toLowerCase() === expected.toLowerCase();
}

export type PaymentResult =
  | { kind: 'confirmed'; proof: X402SettlementVerification }
  | { kind: 'delivered'; settlement: X402SettlementRecord }
  | { kind: 'invalid'; message: string }
  /** Recoverable and non-terminal: the buyer retries the same body and PAYMENT-SIGNATURE. */
  | { kind: 'pending'; settlementId: string }
  | { kind: 'conflict' };

export interface X402RequestContext {
  serviceId: string;
  resourceUrl: string;
  /** Canonical hash of the service ID and request body (see canonical.ts). */
  requestHash: string;
}

const VERIFY_LEASE_MS = 30_000;
/** Settle is only started with this much validity left; otherwise the broadcast could not land in time. */
const MIN_SETTLE_WINDOW_SECONDS = 5;

/** One intent per payer + nonce, whatever else about the request changes. */
export function getX402IntentId(payment: X402PaymentPayload) {
  const { authorization: auth } = payment.payload;
  return createHash('sha256').update(auth.from + ':' + auth.nonce).digest('hex');
}

/** The complete identity a payment authorization is bound to. Compared by canonical hash. */
export function buildX402PaymentIdentity(payment: X402PaymentPayload, context: X402RequestContext): X402PaymentIdentity {
  const { authorization: auth } = payment.payload;
  return {
    protocol: 'x402',
    x402Version: 2,
    scheme: payment.accepted.scheme,
    network: payment.accepted.network,
    asset: payment.accepted.asset.toLowerCase(),
    payer: auth.from.toLowerCase(),
    payee: payment.accepted.payTo.toLowerCase(),
    nonce: auth.nonce.toLowerCase(),
    serviceId: context.serviceId,
    amountAtomic: payment.accepted.amount,
    resourceUrl: context.resourceUrl,
    requestHash: context.requestHash,
    validAfter: auth.validAfter,
    validBefore: auth.validBefore,
  };
}

export async function verifyX402Settlement(
  payment: X402PaymentPayload,
  context: X402RequestContext,
): Promise<PaymentResult> {
  const store = getAgentEconomyStore();
  const { authorization: auth } = payment.payload;
  const settlementId = getX402IntentId(payment);
  const identity = buildX402PaymentIdentity(payment, context);
  const identityHash = canonicalHash(identity);
  const validBefore = Number(auth.validBefore);
  const nowSeconds = () => Math.floor(Date.now() / 1000);

  let intent = await store.getX402PaymentIntent(settlementId);
  // Any difference in the bound identity is a conflict before any facilitator call.
  if (intent && intent.identityHash !== identityHash) return { kind: 'conflict' };
  if (intent?.txHash) {
    const settlement = await store.getX402Settlement(intent.txHash);
    if (settlement?.settlementId === settlementId && settlement.state === 'DELIVERED') {
      return { kind: 'delivered', settlement };
    }
  }
  if (intent?.state === 'FAILED') {
    return { kind: 'invalid', message: intent.failureReason ?? 'This payment authorization was rejected.' };
  }
  if (intent?.state === 'VERIFYING' && intent.leaseExpiresAt && Date.parse(intent.leaseExpiresAt) > Date.now()) {
    return { kind: 'pending', settlementId };
  }

  const failIntent = async (current: X402PaymentIntent, message: string): Promise<PaymentResult> => {
    // Best effort: a lost race here only means another request recorded a newer state.
    await store.updateX402PaymentIntent(settlementId, current.version, { state: 'FAILED', failureReason: message });
    return { kind: 'invalid', message };
  };

  const client = createPublicClient({
    chain: base,
    transport: http(process.env.BASE_RPC_URL || base.rpcUrls.default.http[0], { timeout: 4500, retryCount: 0 }),
  });

  if (!intent) {
    const now = nowSeconds();
    if (validBefore <= now || Number(auth.validAfter) > now ||
        validBefore > now + payment.accepted.maxTimeoutSeconds + 30) {
      return { kind: 'invalid', message: 'Payment authorization expiry does not match the quoted terms.' };
    }
    // Read-only chain lookups happen first; a failure here throws before anything durable or financial.
    const chainId = await client.getChainId();
    if (chainId !== base.id) throw new Error('Base RPC returned an unexpected chain');
    const firstBlock = await client.getBlockNumber();
    const at = new Date().toISOString();
    // Durable, concurrency-safe reservation BEFORE any facilitator verify or settle call.
    const reservation = await store.reserveX402PaymentIntent({
      id: settlementId, requestHash: context.requestHash, identityHash, identity, state: 'RESERVED',
      version: 1, firstBlock: String(firstBlock), createdAt: at, updatedAt: at,
    });
    intent = reservation.record;
    if (intent.identityHash !== identityHash) return { kind: 'conflict' };
    if (intent.state === 'FAILED') {
      return { kind: 'invalid', message: intent.failureReason ?? 'This payment authorization was rejected.' };
    }
  } else {
    const chainId = await client.getChainId().catch(() => null);
    if (chainId === null) return { kind: 'pending', settlementId };
    if (chainId !== base.id) throw new Error('Base RPC returned an unexpected chain');
  }

  // Step 1: facilitator verify. Read-only, so it is safe to repeat after a crash or timeout.
  if (intent.state === 'RESERVED' || intent.state === 'VERIFYING') {
    if (validBefore <= nowSeconds()) return failIntent(intent, 'The authorization expired before it could be settled.');
    const claim = await store.updateX402PaymentIntent(settlementId, intent.version, {
      state: 'VERIFYING', leaseExpiresAt: new Date(Date.now() + VERIFY_LEASE_MS).toISOString(),
    });
    if (!claim.applied || !claim.record) return { kind: 'pending', settlementId };
    intent = claim.record;

    let verified: Awaited<ReturnType<typeof callPayAIFacilitator>>;
    try {
      verified = await callPayAIFacilitator('verify', payment);
    } catch (error) {
      // Nothing was submitted. Hand the step back so the retry verifies again, then surface the
      // outage (the API layer answers 503; this is infrastructure failure, not a pending payment).
      await store.updateX402PaymentIntent(settlementId, intent.version, { state: 'RESERVED' });
      throw error;
    }
    if (verified?.isValid !== true || (verified.payer && !sameAddress(verified.payer, auth.from))) {
      return failIntent(intent, 'The facilitator did not verify the authorization.');
    }
    const advanced = await store.updateX402PaymentIntent(settlementId, intent.version, { state: 'VERIFIED' });
    if (!advanced.applied || !advanced.record) return { kind: 'pending', settlementId };
    intent = advanced.record;
  }

  // Step 2: facilitator settle, at most once. SETTLING is persisted before the call, so a crash or
  // timeout from here on can only be recovered from chain data, never by settling again.
  if (intent.state === 'VERIFIED') {
    if (validBefore - MIN_SETTLE_WINDOW_SECONDS <= nowSeconds()) {
      return failIntent(intent, 'The authorization expired before it could be settled.');
    }
    const claim = await store.updateX402PaymentIntent(settlementId, intent.version, {
      state: 'SETTLING', settleStartedAt: new Date().toISOString(),
    });
    if (!claim.applied || !claim.record) return { kind: 'pending', settlementId };
    intent = claim.record;

    const submitted = await callPayAIFacilitator('settle', payment).catch(() => null);
    if (submitted?.network === payment.accepted.network &&
        typeof submitted.transaction === 'string' && hashPattern.test(submitted.transaction)) {
      const txHash = submitted.transaction.toLowerCase();
      const saved = await store.updateX402PaymentIntent(settlementId, intent.version, { state: 'SETTLED', txHash });
      intent = saved.record && saved.applied ? saved.record : { ...intent, txHash };
    }
  }

  const asset = payment.accepted.asset as Address;
  const payer = auth.from as Address;
  const nonce = auth.nonce as Hex;
  let txHash = intent.txHash as Hex | undefined;
  if (!txHash) {
    // An interrupted facilitator call may already have broadcast the transfer.
    // Locate that authorization's transaction, without asking the buyer to pay again.
    const firstBlock = BigInt(intent.firstBlock);
    const tip = await client.getBlockNumber().catch(() => null);
    if (tip === null || tip < firstBlock) return { kind: 'pending', settlementId };
    const searchEnd = firstBlock + 450n;
    const logs = await client.getLogs({
      address: asset,
      event: authorizationUsed,
      args: { authorizer: payer, nonce },
      fromBlock: firstBlock,
      toBlock: tip < searchEnd ? tip : searchEnd,
      strict: true,
    }).catch(() => null);
    if (!logs) return { kind: 'pending', settlementId };
    txHash = logs.find(log => !log.removed)?.transactionHash ?? undefined;
    if (!txHash) {
      // Unsettled is only proven once the chain itself has passed validBefore: the token contract
      // rejects the authorization after that, so a transfer can no longer appear.
      const latest = await client.getBlock({ blockTag: 'latest' }).catch(() => null);
      const chainPastExpiry = latest?.timestamp != null && Number(latest.timestamp) > validBefore;
      if (validBefore + 45 < nowSeconds() && chainPastExpiry) {
        return failIntent(intent, 'The authorization expired without a confirmed Base transfer.');
      }
      return { kind: 'pending', settlementId };
    }
    // Racing recoverers all persist the same hash; a lost compare-and-set is harmless.
    await store.updateX402PaymentIntent(settlementId, intent.version, { state: 'SETTLED', txHash });
  }

  const receipt = await client.getTransactionReceipt({ hash: txHash }).catch(() => null);
  if (!receipt) return { kind: 'pending', settlementId };
  if (receipt.status !== 'success' || receipt.transactionHash.toLowerCase() !== txHash.toLowerCase() ||
      receipt.blockNumber <= 0n || receipt.blockNumber > BigInt(Number.MAX_SAFE_INTEGER)) {
    return { kind: 'invalid', message: 'The Base transaction did not settle successfully.' };
  }

  const assetLogs = receipt.logs.filter(log => !log.removed && sameAddress(log.address, asset));
  const authorizationLogs = parseEventLogs({ abi: [authorizationUsed], logs: assetLogs, strict: true });
  const transferLogs = parseEventLogs({ abi: [transfer], logs: assetLogs, strict: true });
  const used = authorizationLogs.some(log => sameAddress(log.args.authorizer, auth.from) &&
    log.args.nonce.toLowerCase() === auth.nonce);
  const received = transferLogs.some(log => sameAddress(log.args.from, auth.from) &&
    sameAddress(log.args.to, payment.accepted.payTo) && log.args.value === BigInt(payment.accepted.amount));

  if (!used || !received) {
    return { kind: 'invalid', message: 'The Base receipt does not prove this exact USDC payment.' };
  }

  const finalized = await client.getBlock({ blockTag: 'finalized' }).catch(() => null);
  if (finalized?.number == null || finalized.number < receipt.blockNumber) return { kind: 'pending', settlementId };
  const canonical = await client.getBlock({ blockNumber: receipt.blockNumber }).catch(() => null);
  if (!canonical?.hash || canonical.hash.toLowerCase() !== receipt.blockHash.toLowerCase()) {
    return { kind: 'pending', settlementId };
  }

  return { kind: 'confirmed', proof: { settlementId, txHash, blockNumber: Number(receipt.blockNumber) } };
}

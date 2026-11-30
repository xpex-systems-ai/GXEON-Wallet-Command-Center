import { createHash } from 'node:crypto';
import { createPublicClient, http, isAddress, parseAbiItem, parseEventLogs, type Address, type Hex } from 'viem';
import { base } from 'viem/chains';
import { getAgentEconomyStore } from '../store.js';
import { callPayAIFacilitator } from './payaiClient.js';
import type { X402AcceptOption, X402PaymentPayload, X402SettlementRecord, X402SettlementVerification } from './types.js';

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

type PaymentResult =
  | { kind: 'confirmed'; proof: X402SettlementVerification }
  | { kind: 'delivered'; settlement: X402SettlementRecord }
  | { kind: 'invalid'; message: string }
  | { kind: 'pending' }
  | { kind: 'conflict' };

export async function verifyX402Settlement(
  payment: X402PaymentPayload,
  requestHash: string,
): Promise<PaymentResult> {
  const store = getAgentEconomyStore();
  const { authorization: auth } = payment.payload;
  const compositeSettlementId = createHash('sha256').update([
    payment.accepted.network.toLowerCase(),
    payment.accepted.asset.toLowerCase(),
    auth.from.toLowerCase(),
    payment.accepted.payTo.toLowerCase(),
    auth.nonce.toLowerCase(),
  ].join(':')).digest('hex');
  const legacySettlementId = createHash('sha256').update(auth.from + ':' + auth.nonce).digest('hex');
  let settlementId = compositeSettlementId;
  let intent = await store.getX402PaymentIntent(settlementId);
  // Preserve pending authorizations created by the previous payer:nonce key.
  if (!intent && legacySettlementId !== compositeSettlementId) {
    const legacyIntent = await store.getX402PaymentIntent(legacySettlementId);
    if (legacyIntent) {
      settlementId = legacySettlementId;
      intent = legacyIntent;
    }
  }
  if (intent && intent.requestHash !== requestHash) return { kind: 'conflict' };
  if (intent?.txHash) {
    const settlement = await store.getX402Settlement(intent.txHash);
    if (settlement?.settlementId === settlementId && settlement.state === 'DELIVERED') {
      return { kind: 'delivered', settlement };
    }
  }

  const client = createPublicClient({
    chain: base,
    transport: http(process.env.BASE_RPC_URL || base.rpcUrls.default.http[0], { timeout: 4500, retryCount: 0 }),
  });
  const chainId = await client.getChainId().catch(() => null);
  if (chainId === null) return { kind: 'pending' };
  if (chainId !== base.id) throw new Error('Base RPC returned an unexpected chain');

  if (!intent) {
    const now = Math.floor(Date.now() / 1000);
    if (Number(auth.validBefore) <= now || Number(auth.validAfter) > now ||
        Number(auth.validBefore) > now + payment.accepted.maxTimeoutSeconds + 30) {
      return { kind: 'invalid', message: 'Payment authorization expiry does not match the quoted terms.' };
    }
    const firstBlock = await client.getBlockNumber().catch(() => null);
    if (firstBlock === null) return { kind: 'pending' };
    const reservation = await store.reserveX402PaymentIntent({
      id: settlementId,
      requestHash,
      firstBlock: String(firstBlock),
      state: 'RESERVED',
    });
    intent = reservation.record;
  }
  if (intent.requestHash !== requestHash) return { kind: 'conflict' };

  let txHash = intent.txHash as Hex | undefined;
  if (!txHash) {
    // The reservation is durable before any facilitator request. A short CAS lease
    // ensures only one concurrent request can verify and begin settlement.
    const claimed = await store.claimX402PaymentIntent(settlementId, 15_000);
    if (claimed) {
      let verified: Awaited<ReturnType<typeof callPayAIFacilitator>>;
      try {
        verified = await callPayAIFacilitator('verify', payment);
      } catch (error) {
        if (error instanceof Error && error.message === 'PayAI did not authorize the request.') throw error;
        return { kind: 'pending' };
      }
      if (verified?.isValid !== true || (verified.payer && !sameAddress(verified.payer, auth.from))) {
        return { kind: 'invalid', message: 'The facilitator did not verify the authorization.' };
      }

      // Mark SUBMITTING before the external call. If the process crashes after this
      // point, retries only search Base for the authorization; they never settle twice.
      const maySubmit = await store.markX402PaymentIntentSubmitting(settlementId);
      if (!maySubmit) return { kind: 'pending' };

      const submitted = await callPayAIFacilitator('settle', payment).catch(() => null);
      if (submitted?.network === payment.accepted.network &&
          typeof submitted.transaction === 'string' && hashPattern.test(submitted.transaction)) {
        txHash = submitted.transaction.toLowerCase() as Hex;
        await store.setX402PaymentTransaction(settlementId, txHash);
        intent = { ...intent, txHash, state: 'SUBMITTED' };
      }
    }
  }

  if (!txHash) {
    // A timed-out facilitator request may already have broadcast. Search by the
    // exact EIP-3009 authorization before returning pending; never ask for payment again.
    const asset = payment.accepted.asset as Address;
    const payer = auth.from as Address;
    const nonce = auth.nonce as Hex;
    const firstBlock = BigInt(intent.firstBlock);
    const tip = await client.getBlockNumber().catch(() => null);
    if (tip === null || tip < firstBlock) return { kind: 'pending' };
    const searchEnd = firstBlock + 450n;
    const logs = await client.getLogs({
      address: asset,
      event: authorizationUsed,
      args: { authorizer: payer, nonce },
      fromBlock: firstBlock,
      toBlock: tip < searchEnd ? tip : searchEnd,
      strict: true,
    }).catch(() => null);
    if (!logs) return { kind: 'pending' };
    txHash = logs.find(log => !log.removed)?.transactionHash ?? undefined;
    if (!txHash) {
      const expired = Number(auth.validBefore) + 45 < Date.now() / 1000;
      return expired ? { kind: 'invalid', message: 'The authorization expired without a confirmed Base transfer.' } : { kind: 'pending' };
    }
    await store.setX402PaymentTransaction(settlementId, txHash);
  }

  const asset = payment.accepted.asset as Address;
  const receipt = await client.getTransactionReceipt({ hash: txHash }).catch(() => null);
  if (!receipt) return { kind: 'pending' };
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
  if (finalized?.number == null || finalized.number < receipt.blockNumber) return { kind: 'pending' };
  const canonical = await client.getBlock({ blockNumber: receipt.blockNumber }).catch(() => null);
  if (!canonical?.hash || canonical.hash.toLowerCase() !== receipt.blockHash.toLowerCase()) {
    return { kind: 'pending' };
  }

  return { kind: 'confirmed', proof: { settlementId, txHash, blockNumber: Number(receipt.blockNumber) } };
}

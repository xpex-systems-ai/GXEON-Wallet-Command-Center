import { createPublicClient, decodeEventLog, http, isAddress, parseAbi, type Hex } from 'viem';
import { base } from 'viem/chains';
import { JSON_VALIDATE_PILOT_AMOUNT_ATOMIC } from './x402/pricing.js';

const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const TRANSFER = parseAbi(['event Transfer(address indexed from, address indexed to, uint256 value)']);
const HASH = /^0x[0-9a-f]{64}$/i;
const DIGEST = /^[0-9a-f]{64}$/;
type RecordData = Record<string, unknown>;
type ChainLog = { address: string; data: Hex; topics: readonly Hex[] };
type ChainReceipt = { status: string; transactionHash: string; blockHash: string; blockNumber: bigint; logs: readonly ChainLog[] };

export interface CashChainReader {
  chainId(): Promise<number>;
  receipt(hash: Hex): Promise<ChainReceipt>;
  canonicalHash(height: bigint): Promise<string | null>;
  finalizedHeight(): Promise<bigint | null>;
}

export function createBaseCashChainReader(rpcUrl = 'https://mainnet.base.org'): CashChainReader {
  const client = createPublicClient({ chain: base, transport: http(rpcUrl, { timeout: 8000, retryCount: 1 }) });
  return {
    chainId: () => client.getChainId(),
    receipt: hash => client.getTransactionReceipt({ hash }),
    canonicalHash: async blockNumber => (await client.getBlock({ blockNumber })).hash,
    finalizedHeight: async () => (await client.getBlock({ blockTag: 'finalized' })).number,
  };
}

export type CashCandidateStatus = 'CHAIN_VERIFIED_CANDIDATE' | 'EVIDENCE_MISMATCH' | 'CHAIN_MISMATCH' | 'PENDING_FINALITY' | 'CHAIN_UNAVAILABLE';

// Consumer-side verification only. It never writes a ledger, transfers funds,
// or asserts independent acceptance of the delivered result.
export async function verifyJsonValidateCashCandidate(
  record: RecordData, expectedRecipient: string, reader: CashChainReader,
): Promise<{ status: CashCandidateStatus; cashEngineAcceptance: 'NOT_VERIFIED' }> {
  const done = (status: CashCandidateStatus) => ({ status, cashEngineAcceptance: 'NOT_VERIFIED' as const });
  const { txHash, buyer, recipient, blockNumber, amountAtomic } = record;
  if (!isAddress(expectedRecipient) ||
      record.locallyLinked !== true || record.network !== 'eip155:8453' ||
      typeof txHash !== 'string' || !HASH.test(txHash) ||
      typeof buyer !== 'string' || !isAddress(buyer) ||
      typeof recipient !== 'string' || !isAddress(recipient) ||
      buyer.toLowerCase() === recipient.toLowerCase() ||
      recipient.toLowerCase() !== expectedRecipient.toLowerCase() ||
      amountAtomic !== JSON_VALIDATE_PILOT_AMOUNT_ATOMIC ||
      typeof blockNumber !== 'number' || !Number.isSafeInteger(blockNumber) || blockNumber <= 0 ||
      !['revenueId','receiptId','jobId','settlementId'].every(k => typeof record[k] === 'string' && (record[k] as string).length > 0) ||
      !['resultHash','evidenceHash'].every(k => typeof record[k] === 'string' && DIGEST.test(record[k] as string))) {
    return done('EVIDENCE_MISMATCH');
  }
  try {
    if (await reader.chainId() !== 8453) return done('CHAIN_MISMATCH');
    const receipt = await reader.receipt(txHash as Hex);
    if (receipt.status !== 'success' || receipt.transactionHash.toLowerCase() !== txHash.toLowerCase() ||
        receipt.blockNumber !== BigInt(blockNumber) || !HASH.test(receipt.blockHash)) return done('CHAIN_MISMATCH');
    const finalized = await reader.finalizedHeight();
    if (finalized === null || finalized < receipt.blockNumber) return done('PENDING_FINALITY');
    const canonical = await reader.canonicalHash(receipt.blockNumber);
    if (!canonical || canonical.toLowerCase() !== receipt.blockHash.toLowerCase()) return done('CHAIN_MISMATCH');
    const transfers: bigint[] = [];
    for (const log of receipt.logs) {
      if (log.address.toLowerCase() !== USDC || !log.topics.length) continue;
      try {
        const decoded = decodeEventLog({ abi: TRANSFER, data: log.data, topics: [...log.topics] as [Hex, ...Hex[]], strict: true });
        if (decoded.args.from.toLowerCase() === buyer.toLowerCase() &&
            decoded.args.to.toLowerCase() === recipient.toLowerCase()) transfers.push(decoded.args.value);
      } catch { /* Other token events are not payment evidence. */ }
    }
    if (transfers.length !== 1 || transfers[0] !== BigInt(JSON_VALIDATE_PILOT_AMOUNT_ATOMIC)) return done('CHAIN_MISMATCH');
    return done('CHAIN_VERIFIED_CANDIDATE');
  } catch {
    return done('CHAIN_UNAVAILABLE');
  }
}

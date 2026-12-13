import { describe, expect, it, vi } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, parseAbi, type Hex } from 'viem';
import { verifyJsonValidateCashCandidate, type CashChainReader } from './jsonValidateCashVerifier.js';

const buyer = '0x1111111111111111111111111111111111111111';
const recipient = '0x2222222222222222222222222222222222222222';
const token = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
const txHash = ('0x' + 'a'.repeat(64)) as Hex;
const blockHash = ('0x' + 'b'.repeat(64)) as Hex;
const evidence = {
  revenueId: 'rev_test', receiptId: 'rcpt_test', settlementId: 'settlement_test', jobId: 'job_test',
  txHash, buyer, recipient, blockNumber: 123, amountAtomic: '1000', network: 'eip155:8453',
  resultHash: 'c'.repeat(64), evidenceHash: 'd'.repeat(64), locallyLinked: true,
};
const abi = parseAbi(['event Transfer(address indexed from, address indexed to, uint256 value)']);
function transfer(value = 1000n, address = token) {
  return { address, data: encodeAbiParameters([{ type: 'uint256' }], [value]),
    topics: encodeEventTopics({ abi, eventName: 'Transfer', args: { from: buyer, to: recipient } }) as Hex[] };
}
function chain(): CashChainReader {
  return {
    chainId: vi.fn().mockResolvedValue(8453),
    receipt: vi.fn().mockResolvedValue({ status: 'success', transactionHash: txHash, blockHash, blockNumber: 123n, logs: [transfer()] }),
    canonicalHash: vi.fn().mockResolvedValue(blockHash),
    finalizedHeight: vi.fn().mockResolvedValue(124n),
  };
}
describe('independent cash candidate verification', () => {
  it('verifies a finalized exact transfer but never claims Cash Engine acceptance', async () => {
    expect(await verifyJsonValidateCashCandidate(evidence, recipient, chain())).toEqual({
      status: 'CHAIN_VERIFIED_CANDIDATE', cashEngineAcceptance: 'NOT_VERIFIED',
    });
  });
  it('rejects wrong recipient, unlinked evidence, amount and digest before accessing chain', async () => {
    const reader = chain();
    for (const row of [{ ...evidence, recipient: buyer }, { ...evidence, locallyLinked: false },
      { ...evidence, amountAtomic: '999' }, { ...evidence, resultHash: 'bad' }]) {
      expect((await verifyJsonValidateCashCandidate(row, recipient, reader)).status).toBe('EVIDENCE_MISMATCH');
    }
    expect(reader.chainId).not.toHaveBeenCalled();
  });
  it('rejects historical 0.01 USDC evidence from the 0.001 USDC pilot without accessing chain', async () => {
    const reader = chain();
    expect(await verifyJsonValidateCashCandidate({ ...evidence, amountAtomic: '10000' }, recipient, reader)).toEqual({
      status: 'EVIDENCE_MISMATCH', cashEngineAcceptance: 'NOT_VERIFIED',
    });
    expect(reader.chainId).not.toHaveBeenCalled();
    expect(reader.receipt).not.toHaveBeenCalled();
  });
  it('rejects wrong chain, orphaned block, wrong token, amount, duplicate transfer and reverted receipt', async () => {
    for (const override of [
      { chainId: vi.fn().mockResolvedValue(1) },
      { canonicalHash: vi.fn().mockResolvedValue('0x' + 'f'.repeat(64)) },
      ...[[transfer(999n)], [transfer(1000n, buyer)], [transfer(), transfer()]].map(logs => ({
        receipt: vi.fn().mockResolvedValue({ status: 'success', transactionHash: txHash, blockHash, blockNumber: 123n, logs }),
      })),
      { receipt: vi.fn().mockResolvedValue({ status: 'reverted', transactionHash: txHash, blockHash, blockNumber: 123n, logs: [transfer()] }) },
    ]) {
      expect((await verifyJsonValidateCashCandidate(evidence, recipient, { ...chain(), ...override })).status).toBe('CHAIN_MISMATCH');
    }
  });
  it('does not accept unfinalized or unavailable chain data', async () => {
    expect((await verifyJsonValidateCashCandidate(evidence, recipient, { ...chain(), finalizedHeight: vi.fn().mockResolvedValue(122n) })).status).toBe('PENDING_FINALITY');
    expect((await verifyJsonValidateCashCandidate(evidence, recipient, { ...chain(), receipt: vi.fn().mockRejectedValue(new Error('rpc error')) })).status).toBe('CHAIN_UNAVAILABLE');
  });
});

import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { verifyX402Settlement } from './x402/settlementVerifier.js';
import type { X402ExecutionStore } from './jsonValidatePostgres.js';
import type { X402PaymentPayload, X402SettlementRecord } from './x402/types.js';

const payer = '0x' + '11'.repeat(20);
const payTo = '0x' + '22'.repeat(20);
const nonce = '0x' + '33'.repeat(32);
const txHash = ('0x' + '44'.repeat(32)) as `0x${string}`;
const id = createHash('sha256').update(payer + ':' + nonce).digest('hex');
const payment: X402PaymentPayload = {
  x402Version: 2,
  accepted: { scheme: 'exact', network: 'eip155:8453', amount: '10000', asset: '0x' + '55'.repeat(20), payTo, maxTimeoutSeconds: 60 },
  payload: { signature: 'synthetic', authorization: { from: payer, to: payTo, value: '10000', validAfter: '0', validBefore: '1', nonce } },
};

describe('legacy recovery-only verifier guard', () => {
  it('rejects an unregistered authorization before chain or facilitator access', async () => {
    const reserve = vi.fn();
    const store = {
      getX402PaymentIntent: vi.fn().mockResolvedValue(null),
      reserveX402PaymentIntent: reserve,
    } as unknown as X402ExecutionStore;
    expect(await verifyX402Settlement(payment, 'request', store, true)).toEqual({ kind: 'newPaymentBlocked' });
    expect(store.getX402PaymentIntent).toHaveBeenCalledWith(id);
    expect(reserve).not.toHaveBeenCalled();
  });

  it('rejects conflicting legacy request identity before any new reservation', async () => {
    const reserve = vi.fn();
    const store = {
      getX402PaymentIntent: vi.fn().mockResolvedValue({ id, requestHash: 'different', firstBlock: '1' }),
      reserveX402PaymentIntent: reserve,
    } as unknown as X402ExecutionStore;
    expect(await verifyX402Settlement(payment, 'request', store, true)).toEqual({ kind: 'conflict' });
    expect(reserve).not.toHaveBeenCalled();
  });

  it('preserves already delivered receipt recovery', async () => {
    const settlement = { settlementId: id, txHash, state: 'DELIVERED' } as X402SettlementRecord;
    const reserve = vi.fn();
    const store = {
      getX402PaymentIntent: vi.fn().mockResolvedValue({ id, requestHash: 'request', firstBlock: '1', txHash }),
      getX402Settlement: vi.fn().mockResolvedValue(settlement),
      reserveX402PaymentIntent: reserve,
    } as unknown as X402ExecutionStore;
    expect(await verifyX402Settlement(payment, 'request', store, true)).toEqual({ kind: 'delivered', settlement });
    expect(reserve).not.toHaveBeenCalled();
  });
});

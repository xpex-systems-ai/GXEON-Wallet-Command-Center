import { describe, expect, it, vi } from 'vitest';
import { JsonValidatePostgresAdapter } from './jsonValidatePostgres.js';
import { handleX402CapabilityExecution } from './x402/middleware.js';
import { getPaymentPayload, verifyX402Settlement } from './x402/settlementVerifier.js';
import type { X402PaymentPayload, X402SettlementRecord } from './x402/types.js';

vi.mock('./x402/readiness.js', () => ({
  X402_BASE_NETWORK: 'eip155:8453',
  getX402Readiness: vi.fn().mockResolvedValue({
    enabled: true,
    payTo: '0x' + '22'.repeat(20),
  }),
}));
vi.mock('./x402/settlementVerifier.js', () => ({
  getPaymentPayload: vi.fn(),
  verifyX402Settlement: vi.fn(),
}));

describe('JSON Validate PostgreSQL x402 middleware (synthetic)', () => {
  it('uses one injected adapter for verification, atomic delivery and original receipt replay', async () => {
    const txHash = ('0x' + 'ab'.repeat(32)) as `0x${string}`;
    const payer = '0x' + '11'.repeat(20);
    const payTo = '0x' + '22'.repeat(20);
    const asset = '0x' + '33'.repeat(20);
    const payment: X402PaymentPayload = {
      x402Version: 2,
      accepted: { scheme: 'exact', network: 'eip155:8453', amount: '1000', asset, payTo, maxTimeoutSeconds: 60 },
      payload: { signature: 'synthetic', authorization: { from: payer, to: payTo, value: '1000', validAfter: '0', validBefore: '1', nonce: 'synthetic' } },
    };
    vi.mocked(getPaymentPayload).mockReturnValue(payment);
    let committed: Record<string, unknown> | undefined;
    let commitCount = 0;
    const fetchImpl: typeof fetch = vi.fn(async (url, init) => {
      const name = String(url).split('/').pop();
      if (name === 'json_validate_commit_verified_delivery') {
        committed = JSON.parse(String(init?.body)) as Record<string, unknown>;
        commitCount++;
        return new Response('true');
      }
      if (name === 'json_validate_get_receipt') return new Response(JSON.stringify(committed?.p_receipt));
      if (name === 'json_validate_get_result') return new Response(JSON.stringify(committed?.p_result));
      throw new Error('UNEXPECTED_RPC_' + name);
    });
    const adapter = new JsonValidatePostgresAdapter({
      url: 'https://preview.supabase.co',
      secretKey: 'sb_secret_preview_only',
      fetchImpl,
    });
    vi.mocked(verifyX402Settlement).mockResolvedValueOnce({
      kind: 'confirmed', proof: { settlementId: 'synthetic_intent', txHash, blockNumber: 100 },
    });
    const request = {
      serviceId: 'gxeon_json_validate_v1',
      resourceUrl: 'https://preview.example/x402/json-validate',
      input: { payload: { ready: true } },
      headers: { 'payment-signature': 'synthetic' },
      executionStore: adapter,
    };
    const challenge = await handleX402CapabilityExecution({ ...request, headers: {}, pilotBuyer: payer });
    expect(challenge.statusCode).toBe(402);
    expect(JSON.parse(Buffer.from(challenge.headers['PAYMENT-REQUIRED'], 'base64').toString('utf8')).accepts[0].amount).toBe('1000');
    const rejectedBuyer = await handleX402CapabilityExecution({ ...request, pilotBuyer: '0x' + '44'.repeat(20) });
    expect(rejectedBuyer.statusCode).toBe(403);
    expect(verifyX402Settlement).not.toHaveBeenCalled();
    expect(commitCount).toBe(0);
    const first = await handleX402CapabilityExecution({ ...request, pilotBuyer: payer });
    expect(first.statusCode).toBe(200);
    expect(committed?.p_receipt).toMatchObject({ amountAtomic: '1000', amountUsdc: '0.001000' });
    expect(committed?.p_revenue).toMatchObject({ amountAtomic: '1000', amountUsdc: 0.001 });
    expect(first.headers['X-402-Receipt']).toBeTruthy();
    expect(vi.mocked(verifyX402Settlement)).toHaveBeenCalledWith(expect.anything(), expect.any(String), adapter);
    expect(committed?.p_outbox).toMatchObject({
      idempotencyKey: 'json_validate:' + txHash,
      eventType: 'json_validate.delivery.completed',
    });
    vi.mocked(verifyX402Settlement).mockResolvedValueOnce({
      kind: 'delivered',
      settlement: committed?.p_settlement as X402SettlementRecord,
    });
    const replay = await handleX402CapabilityExecution({ ...request, pilotBuyer: payer });
    expect(replay.statusCode).toBe(200);
    expect(replay.body).toEqual(first.body);
    expect(replay.headers['X-402-Receipt']).toBe(first.headers['X-402-Receipt']);
    expect(commitCount).toBe(1);
  });
});

describe('controlled pilot legacy isolation (synthetic)', () => {
  it.each(['gxeon_json_validate_v1', 'gxeon_csv_audit_v1'])('blocks new quotes and signed new intents for %s', async (serviceId) => {
    vi.stubEnv('JSON_VALIDATE_POSTGRES_PAYMENT_PILOT', 'true');
    vi.clearAllMocks();
    try {
      const payer = '0x' + '11'.repeat(20);
      const payTo = '0x' + '22'.repeat(20);
      const payment: X402PaymentPayload = {
        x402Version: 2,
        accepted: { scheme: 'exact', network: 'eip155:8453', amount: '10000', asset: '0x' + '33'.repeat(20), payTo, maxTimeoutSeconds: 60 },
        payload: { signature: 'synthetic', authorization: { from: payer, to: payTo, value: '10000', validAfter: '0', validBefore: '1', nonce: 'synthetic' } },
      };
      const adapter = new JsonValidatePostgresAdapter({
        url: 'https://preview.supabase.co', secretKey: 'sb_secret_synthetic_only',
        fetchImpl: vi.fn(async () => { throw new Error('UNEXPECTED_RPC'); }),
      });
      const request = {
        serviceId,
        resourceUrl: 'https://example.test/x402/' + (serviceId.includes('csv') ? 'csv-audit' : 'json-validate'),
        input: serviceId.includes('csv') ? { csv: 'id,name\n1,Ana', hasHeader: true } : { payload: { ready: true } },
        headers: {},
        executionStore: adapter,
      };
      const quote = await handleX402CapabilityExecution(request);
      expect(quote.statusCode).toBe(503);
      expect(quote.headers['PAYMENT-REQUIRED']).toBeUndefined();
      expect(verifyX402Settlement).not.toHaveBeenCalled();
      vi.mocked(getPaymentPayload).mockReturnValue(payment);
      vi.mocked(verifyX402Settlement).mockResolvedValueOnce({ kind: 'newPaymentBlocked' });
      const signed = await handleX402CapabilityExecution({ ...request, headers: { 'payment-signature': 'synthetic' } });
      expect(signed.statusCode).toBe(503);
      expect(signed.headers['PAYMENT-REQUIRED']).toBeUndefined();
      expect(verifyX402Settlement).toHaveBeenCalledWith(expect.anything(), expect.any(String), adapter, true);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

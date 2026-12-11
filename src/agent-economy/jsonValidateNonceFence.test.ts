import { describe, expect, it, vi } from 'vitest';
import { createJsonValidateFencedStore } from './jsonValidateNonceFence.js';
import type { X402ExecutionStore } from './jsonValidatePostgres.js';
import type { X402PaymentIntent } from './x402/types.js';

function intents() {
  const records = new Map<string, X402PaymentIntent>();
  return {
    getX402PaymentIntent: vi.fn(async (id: string) => records.get(id) ?? null),
    reserveX402PaymentIntent: vi.fn(async (intent: X402PaymentIntent) => {
      const record = records.get(intent.id);
      if (record) return { created: false, record };
      records.set(intent.id, intent);
      return { created: true, record: intent };
    }),
  };
}
function fixture() {
  const global = intents();
  const local = {
    ...intents(),
    setX402PaymentTransaction: vi.fn(),
    getX402Settlement: vi.fn(),
    commitX402Delivery: vi.fn(),
    getX402Receipt: vi.fn(),
    getJobResult: vi.fn(),
    recordSecurityEvent: vi.fn(),
  } as unknown as X402ExecutionStore;
  return { global, local, fenced: createJsonValidateFencedStore(local, global) };
}
const intent = { id: 'nonce1', requestHash: 'hash1', firstBlock: '100' };

describe('JSON Validate global nonce fence', () => {
  it('has exactly one PostgreSQL reservation winner while blocking legacy settlement', async () => {
    const { global, local, fenced } = fixture();
    const results = await Promise.all([fenced.reserveX402PaymentIntent(intent),fenced.reserveX402PaymentIntent(intent)]);
    expect(results.filter(x => x.created)).toHaveLength(1);
    const legacy = await global.reserveX402PaymentIntent(intent);
    expect(legacy.created).toBe(false);
    expect(legacy.record.requestHash).not.toBe(intent.requestHash);
    expect(await fenced.getX402PaymentIntent(intent.id)).toEqual(intent);
    expect(local.commitX402Delivery).not.toHaveBeenCalled();
  });
  it('does not take a nonce that already belongs to the legacy handler', async () => {
    const { global, local, fenced } = fixture();
    await global.reserveX402PaymentIntent(intent);
    const result = await fenced.reserveX402PaymentIntent(intent);
    expect(result.created).toBe(false);
    expect(result.record.requestHash).not.toBe(intent.requestHash);
    expect(local.reserveX402PaymentIntent).not.toHaveBeenCalled();
  });
  it('recovers the fence after an interrupted PostgreSQL reservation', async () => {
    const { global, local, fenced } = fixture();
    vi.mocked(local.reserveX402PaymentIntent).mockRejectedValueOnce(new Error('temporary outage'));
    await expect(fenced.reserveX402PaymentIntent(intent)).rejects.toThrow('temporary outage');
    expect(await fenced.getX402PaymentIntent(intent.id)).toBeNull();
    const result = await fenced.reserveX402PaymentIntent({ ...intent, firstBlock: '200' });
    expect(result.created).toBe(true);
    expect(result.record.firstBlock).toBe('100');
    expect((await global.getX402PaymentIntent(intent.id))?.requestHash).not.toBe(intent.requestHash);
  });
  it('rejects different payloads and does not reserve them locally', async () => {
    const { local, fenced } = fixture();
    await fenced.reserveX402PaymentIntent(intent);
    const result = await fenced.reserveX402PaymentIntent({ ...intent, requestHash: 'different' });
    expect(result.created).toBe(false);
    expect(result.record.requestHash).not.toBe('different');
    expect(local.reserveX402PaymentIntent).toHaveBeenCalledTimes(1);
  });
  it('fails closed if the global nonce store is unavailable', async () => {
    const { global, local, fenced } = fixture();
    global.reserveX402PaymentIntent.mockRejectedValueOnce(new Error('global store unavailable'));
    await expect(fenced.reserveX402PaymentIntent(intent)).rejects.toThrow('global store unavailable');
    expect(local.reserveX402PaymentIntent).not.toHaveBeenCalled();
  });
});

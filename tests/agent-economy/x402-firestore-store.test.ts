import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OutboxJob } from '../../src/agent-economy/types.js';
import type { X402PaymentIntent } from '../../src/agent-economy/x402/types.js';

// A fake Firestore REST client with the real semantics the store relies on:
// create-only POST, all-or-nothing commits, and exists / updateTime preconditions.
const fake = vi.hoisted(() => {
  type Row = { data: Record<string, any>; updateTime: string };
  const docs = new Map<string, Row>();
  let clock = 0;
  const state = { commits: 0, queries: 0 };
  const key = (collection: string, id: string) => collection + '/' + id;
  class FakeClient {
    async get(collection: string, id: string) {
      const row = docs.get(key(collection, id));
      return row ? { data: structuredClone(row.data), updateTime: row.updateTime } : null;
    }
    async createIfAbsent(collection: string, id: string, data: Record<string, any>) {
      await Promise.resolve();
      const existing = docs.get(key(collection, id));
      if (existing) return { created: false, document: { data: structuredClone(existing.data), updateTime: existing.updateTime } };
      const row = { data: structuredClone(data), updateTime: 't' + ++clock };
      docs.set(key(collection, id), row);
      return { created: true, document: { data: structuredClone(row.data), updateTime: row.updateTime } };
    }
    async set(collection: string, id: string, data: Record<string, any>) {
      const row = docs.get(key(collection, id));
      docs.set(key(collection, id), { data: { ...(row?.data ?? {}), ...structuredClone(data) }, updateTime: 't' + ++clock });
    }
    makeUpdateWrite(collection: string, id: string, data: Record<string, any>, options?: { exists?: boolean; updateTime?: string }) {
      return { collection, id, data: structuredClone(data), options };
    }
    async conditionalCommit(writes: any[]) {
      await Promise.resolve();
      state.commits++;
      for (const write of writes) {
        const row = docs.get(key(write.collection, write.id));
        if (write.options?.exists === false && row) return 'CONFLICT';
        if (write.options?.updateTime && row?.updateTime !== write.options.updateTime) return 'CONFLICT';
      }
      for (const write of writes) {
        docs.set(key(write.collection, write.id), { data: write.data, updateTime: 't' + ++clock });
      }
      return 'COMMITTED';
    }
    async queryEqualsStrict(collection: string, field: string, value: string) {
      state.queries++;
      return [...docs].filter(([name, row]) => name.startsWith(collection + '/') && row.data[field] === value)
        .map(([, row]) => ({ data: structuredClone(row.data), updateTime: row.updateTime }));
    }
  }
  return { FakeClient, docs, state };
});

vi.mock('../../api/_firestoreRest.js', () => ({
  FirestoreRestClient: fake.FakeClient,
  isFirestoreRestConfigured: () => true,
}));

const { FirestoreAgentEconomyStore } = await import('../../src/agent-economy/store.js');
const { buildX402DeliveryOutbox, listPendingX402Outbox, dispatchPendingX402Outbox } =
  await import('../../src/agent-economy/x402/outbox.js');

const identity = {
  protocol: 'x402', x402Version: 2, scheme: 'exact', network: 'eip155:8453', asset: '0xasset', payer: '0xpayer',
  payee: '0xpayee', nonce: '0xnonce', serviceId: 'gxeon_json_validate_v1', amountAtomic: '10000',
  resourceUrl: 'https://example.com/x402/json-validate', requestHash: 'r', validAfter: '1', validBefore: '2',
} as const;
const intent = (): X402PaymentIntent => ({
  id: 'intent1', requestHash: 'r', identityHash: 'h', identity: { ...identity }, state: 'RESERVED', version: 1,
  firstBlock: '40', createdAt: 'now', updatedAt: 'now',
});

function delivery(txHash: string, settlementId: string) {
  const createdAt = new Date().toISOString();
  const settlement = {
    txHash, settlementId, network: 'eip155:8453', payer: '0xpayer', recipient: '0xpayee', asset: '0xasset',
    amountAtomic: '10000', amountUsdc: 0.01, serviceId: 'gxeon_json_validate_v1', quantity: 1,
    state: 'DELIVERED' as const, claimedAt: createdAt, blockNumber: 42, jobId: 'job1', receiptId: 'rcpt1',
  };
  const receipt = { receiptId: 'rcpt1', createdAt, jobId: 'job1' } as any;
  const revenue = {
    revenueId: 'rev_rcpt1', rail: 'x402' as const, asset: 'USDC' as const, network: 'eip155:8453', txHash,
    serviceId: 'gxeon_json_validate_v1', buyer: '0xpayer', amountAtomic: '10000', amountUsdc: 0.01,
    status: 'SETTLED' as const, verifiedAt: createdAt, jobId: 'job1', receiptId: 'rcpt1',
  };
  return {
    settlement, receipt, revenue,
    job: { jobId: 'job1' } as any,
    result: { jobId: 'job1', results: [{}] } as any,
    outbox: buildX402DeliveryOutbox({ settlement, receipt, revenue }),
  };
}

beforeEach(() => { fake.docs.clear(); fake.state.commits = 0; fake.state.queries = 0; });

describe('Firestore x402 payment intent store', () => {
  it('creates exactly one intent under concurrent reservation', async () => {
    const store = new FirestoreAgentEconomyStore();
    const results = await Promise.all(Array.from({ length: 10 }, () => store.reserveX402PaymentIntent(intent())));
    expect(results.filter(item => item.created)).toHaveLength(1);
    expect([...fake.docs.keys()].filter(name => name.startsWith('x402_payment_intents/'))).toHaveLength(1);
  });

  it('applies exactly one of several concurrent compare-and-set claims', async () => {
    const store = new FirestoreAgentEconomyStore();
    await store.reserveX402PaymentIntent(intent());
    const claims = await Promise.all(Array.from({ length: 6 }, () =>
      store.updateX402PaymentIntent('intent1', 1, { state: 'VERIFYING' })));
    expect(claims.filter(item => item.applied)).toHaveLength(1);
    expect(await store.getX402PaymentIntent('intent1')).toMatchObject({ state: 'VERIFYING', version: 2 });
    expect(await store.updateX402PaymentIntent('missing', 1, {})).toEqual({ applied: false, record: null });
  });
});

describe('Firestore x402 transactional outbox', () => {
  it('writes the outbox event in the delivery commit, exactly once, and the reader returns it', async () => {
    const store = new FirestoreAgentEconomyStore();
    const tx = '0x' + '55'.repeat(32);
    const outcomes = await Promise.all(Array.from({ length: 5 }, () => store.commitX402Delivery(delivery(tx, 'settle1'))));
    expect(outcomes.filter(Boolean)).toHaveLength(1);
    expect([...fake.docs.keys()].filter(name => name.startsWith('outbox_jobs/'))).toEqual(['outbox_jobs/out_x402_settle1']);
    expect(fake.docs.has('machine_revenue/rev_rcpt1')).toBe(true);

    const pending = await listPendingX402Outbox(store);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ outboxId: 'out_x402_settle1', kind: 'X402_DELIVERY', status: 'PENDING' });
    expect(fake.state.queries).toBeGreaterThan(0);
  });

  it('keeps events pending without an acknowledgement and completes them only with one', async () => {
    const store = new FirestoreAgentEconomyStore();
    await store.commitX402Delivery(delivery('0x' + '56'.repeat(32), 'settle2'));
    await dispatchPendingX402Outbox(store, { deliver: async () => { throw new Error('down'); } });
    expect(await store.listPendingOutbox()).toHaveLength(1);
    await dispatchPendingX402Outbox(store, { deliver: async (event: OutboxJob) => ({ acknowledged: true, ackId: 'ack', idempotencyKey: event.outboxId }) });
    expect(await store.listPendingOutbox()).toHaveLength(0);
    expect(await store.getOutbox('out_x402_settle2')).toMatchObject({ status: 'COMPLETED', ackId: 'ack', kind: 'X402_DELIVERY' });
  });
});

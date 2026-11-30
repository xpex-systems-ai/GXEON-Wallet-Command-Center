import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, parseAbiItem, type Hex } from 'viem';
import { getAgentEconomyStore, resetAgentEconomyStoreForTesting } from '../../src/agent-economy/store.js';
import { handleX402CapabilityExecution } from '../../src/agent-economy/x402/middleware.js';
import { describeX402Service } from '../../src/agent-economy/x402/discovery.js';
import { canonicalHash, canonicalJson } from '../../src/agent-economy/x402/canonical.js';
import {
  buildX402PaymentIdentity, getPaymentPayload, getX402IntentId, verifyX402Settlement,
} from '../../src/agent-economy/x402/settlementVerifier.js';
import {
  dispatchPendingX402Outbox, listPendingX402Outbox, getApprovedX402OutboxAdapter,
} from '../../src/agent-economy/x402/outbox.js';

const mocks = vi.hoisted(() => ({
  getChainId: vi.fn(), getBlockNumber: vi.fn(), getLogs: vi.fn(), getTransactionReceipt: vi.fn(),
  getBlock: vi.fn(), facilitator: vi.fn(),
}));

vi.mock('viem', async (importOriginal) => ({
  ...await importOriginal<typeof import('viem')>(),
  createPublicClient: () => mocks,
}));
vi.mock('../../src/agent-economy/x402/readiness.js', () => ({
  X402_BASE_NETWORK: 'eip155:8453',
  getX402Readiness: async () => ({ enabled: true, payTo: '0x' + '22'.repeat(20) }),
}));
vi.mock('../../src/agent-economy/x402/payaiClient.js', () => ({ callPayAIFacilitator: mocks.facilitator }));

const payTo = ('0x' + '22'.repeat(20)) as Hex;
const payer = ('0x' + '33'.repeat(20)) as Hex;
const nonce = ('0x' + '44'.repeat(32)) as Hex;
const txHash = ('0x' + '55'.repeat(32)) as Hex;
const blockHash = ('0x' + '66'.repeat(32)) as Hex;
const authorizationEvent = parseAbiItem('event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce)');
const transferEvent = parseAbiItem('event Transfer(address indexed from, address indexed to, uint256 value)');
const serviceId = 'gxeon_json_validate_v1';
const resourceUrl = 'https://example.com/x402/json-validate';
const body = { payload: { check: true }, schema: { type: 'object', required: ['check'] } };

const ops = () => mocks.facilitator.mock.calls.map(([operation]) => operation as string);
const count = (operation: string) => ops().filter(item => item === operation).length;

async function challenge() {
  const unpaid = await handleX402CapabilityExecution({ serviceId, resourceUrl, input: body, headers: {} });
  return unpaid.body as { resource: unknown; accepts: any[] };
}

async function signed(overrides: { nonce?: Hex } = {}) {
  const { resource, accepts } = await challenge();
  const now = Math.floor(Date.now() / 1000);
  return Buffer.from(JSON.stringify({
    x402Version: 2, resource, accepted: accepts[0],
    payload: {
      signature: '0x' + 'ab'.repeat(65),
      authorization: {
        from: payer, to: payTo, value: '10000', nonce: overrides.nonce ?? nonce,
        validAfter: String(now - 1), validBefore: String(now + 60),
      },
    },
  })).toString('base64');
}

function onChain(blockNumber = 42n) {
  const txLog = { blockHash, blockNumber, transactionHash: txHash, transactionIndex: 0, address: '', removed: false };
  const authorizationLog = {
    ...txLog, logIndex: 0, data: '0x',
    topics: encodeEventTopics({ abi: [authorizationEvent], eventName: 'AuthorizationUsed', args: { authorizer: payer, nonce } }),
  };
  const transferLog = {
    ...txLog, logIndex: 1, data: encodeAbiParameters([{ type: 'uint256' }], [10000n]),
    topics: encodeEventTopics({ abi: [transferEvent], eventName: 'Transfer', args: { from: payer, to: payTo } }),
  };
  return { authorizationLog, transferLog };
}

/** Makes the broadcast transfer visible on chain, and finalized. */
async function confirmOnChain() {
  const { accepts } = await challenge();
  const { authorizationLog, transferLog } = onChain();
  authorizationLog.address = transferLog.address = accepts[0].asset;
  mocks.getBlockNumber.mockResolvedValue(42n);
  mocks.getLogs.mockResolvedValue([authorizationLog]);
  mocks.getTransactionReceipt.mockResolvedValue({
    status: 'success', transactionHash: txHash, blockNumber: 42n, blockHash, logs: [authorizationLog, transferLog],
  });
  mocks.getBlock.mockImplementation(async ({ blockTag }) =>
    blockTag === 'finalized' ? { number: 42n } : { hash: blockHash, timestamp: BigInt(Math.floor(Date.now() / 1000)) });
}

beforeEach(() => {
  vi.resetAllMocks();
  resetAgentEconomyStoreForTesting();
  mocks.getChainId.mockResolvedValue(8453);
  mocks.getBlockNumber.mockResolvedValue(41n);
  mocks.getLogs.mockResolvedValue([]);
  mocks.getTransactionReceipt.mockResolvedValue(null);
  mocks.getBlock.mockImplementation(async ({ blockTag }) =>
    blockTag === 'finalized' ? { number: 41n } : { hash: blockHash, timestamp: BigInt(Math.floor(Date.now() / 1000)) });
  mocks.facilitator.mockImplementation(async (operation: string) =>
    operation === 'verify' ? { isValid: true, payer } : { success: true, network: 'eip155:8453', transaction: txHash });
});
afterEach(() => vi.restoreAllMocks());

const send = (header: string, input: unknown = body, url = resourceUrl) =>
  handleX402CapabilityExecution({ serviceId, resourceUrl: url, input, headers: { 'PAYMENT-SIGNATURE': header } });

describe('x402 intent reservation and concurrency', () => {
  it('runs one verify/settle and records one delivery, revenue and outbox event under concurrent replay', async () => {
    const header = await signed();
    await confirmOnChain();
    const store = getAgentEconomyStore();

    const first = await Promise.all(Array.from({ length: 8 }, () => send(header)));
    for (const res of first) expect([200, 202]).toContain(res.statusCode);
    for (const res of first.filter(item => item.statusCode === 202)) {
      expect(res.headers['PAYMENT-RESPONSE']).toBeUndefined();
      expect(res.body).not.toHaveProperty('receipt');
    }
    const settled = await Promise.all(Array.from({ length: 4 }, () => send(header)));
    const delivered = [...first, ...settled].filter(item => item.statusCode === 200);
    expect(delivered.length).toBeGreaterThan(0);
    for (const res of delivered) expect(res.headers['X-402-Receipt']).toBe(delivered[0].headers['X-402-Receipt']);

    expect(count('verify')).toBe(1);
    expect(count('settle')).toBe(1);
    expect(await store.listMachineRevenue()).toHaveLength(1);
    const pending = await listPendingX402Outbox(store);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ kind: 'X402_DELIVERY', status: 'PENDING', attemptCount: 0 });
    expect(pending[0].payload).toMatchObject({ txHash, serviceId, amountAtomic: '10000' });
  });

  it('reserves the durable intent before any facilitator call', async () => {
    const store = getAgentEconomyStore();
    const header = await signed();
    mocks.facilitator.mockImplementation(async () => {
      const intent = await store.getX402PaymentIntent(getX402IntentId(
        getPaymentPayload(header, (await challenge()).accepts[0], resourceUrl)!));
      expect(intent).not.toBeNull();
      throw new Error('facilitator down');
    });
    await expect(send(header)).rejects.toThrow('facilitator down');
    expect(count('verify')).toBe(1);
    expect(count('settle')).toBe(0);
  });

  it('treats equal request bodies with different property order as the same request', async () => {
    const header = await signed();
    await send(header);
    const reordered = { schema: { required: ['check'], type: 'object' }, payload: { check: true } };
    const res = await send(header, reordered);
    expect(res.statusCode).not.toBe(409);
    expect(count('verify')).toBe(1);
    expect(canonicalJson({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: null } })).toBe('{"a":{"c":null,"d":[2,{"y":2,"z":1}]},"b":1}');
    expect(canonicalHash({ a: 1, b: 2 })).toBe(canonicalHash({ b: 2, a: 1 }));
    expect(() => canonicalJson({ a: undefined })).toThrow();
  });
});

describe('x402 idempotency conflicts are rejected before the facilitator', () => {
  it('conflicts on a changed request body or resource URL', async () => {
    const header = await signed();
    await send(header);
    const before = ops();
    expect((await send(header, { ...body, payload: { check: false } })).statusCode).toBe(409);
    expect((await send(header, body, 'https://example.com/other')).statusCode).not.toBe(200);
    expect(ops()).toEqual(before);
  });

  it('conflicts when the same nonce is reused with a different network, token, recipient, service or amount', async () => {
    const header = await signed();
    await send(header);
    const before = ops();
    const { accepts } = await challenge();
    const payment = getPaymentPayload(header, accepts[0], resourceUrl)!;
    const requestHash = canonicalHash({ serviceId, input: body });
    const context = { serviceId, resourceUrl, requestHash };
    const variants = [
      { ...payment, accepted: { ...payment.accepted, network: 'eip155:1' } },
      { ...payment, accepted: { ...payment.accepted, asset: '0x' + '99'.repeat(20) } },
      { ...payment, accepted: { ...payment.accepted, payTo: '0x' + '98'.repeat(20) } },
      { ...payment, accepted: { ...payment.accepted, amount: '20000' } },
    ];
    for (const variant of variants) expect(await verifyX402Settlement(variant, context)).toEqual({ kind: 'conflict' });
    expect(await verifyX402Settlement(payment, { ...context, serviceId: 'gxeon_csv_audit_v1' })).toEqual({ kind: 'conflict' });
    expect(await verifyX402Settlement(payment, { ...context, requestHash: 'x' })).toEqual({ kind: 'conflict' });
    expect(buildX402PaymentIdentity(payment, context)).toMatchObject({
      protocol: 'x402', network: 'eip155:8453', payer, payee: payTo, nonce, serviceId, amountAtomic: '10000', resourceUrl,
    });
    expect(ops()).toEqual(before);
  });
});

describe('x402 crash and timeout recovery', () => {
  it('resumes an intent reserved before a crash without a second reservation or buyer action', async () => {
    const store = getAgentEconomyStore();
    const header = await signed();
    const { accepts } = await challenge();
    const payment = getPaymentPayload(header, accepts[0], resourceUrl)!;
    const identity = buildX402PaymentIdentity(payment, { serviceId, resourceUrl, requestHash: canonicalHash({ serviceId, input: body }) });
    const at = new Date().toISOString();
    await store.reserveX402PaymentIntent({
      id: getX402IntentId(payment), requestHash: identity.requestHash, identityHash: canonicalHash(identity), identity,
      state: 'RESERVED', version: 1, firstBlock: '40', createdAt: at, updatedAt: at,
    });
    await confirmOnChain();
    await send(header);
    const res = await send(header);
    expect(res.statusCode).toBe(200);
    expect(ops()).toEqual(['verify', 'settle']);
  });

  it('recovers a settle that broadcast but crashed before the tx hash was stored, without settling twice', async () => {
    const store = getAgentEconomyStore();
    const header = await signed();
    const original = store.updateX402PaymentIntent.bind(store);
    const crash = vi.spyOn(store, 'updateX402PaymentIntent').mockImplementation(async (id, version, patch) => {
      if (patch.txHash) throw new Error('process crashed before persisting the tx hash');
      return original(id, version, patch);
    });
    await expect(send(header)).rejects.toThrow('crashed');
    expect((await store.getX402PaymentIntent(getX402IntentId(
      getPaymentPayload(header, (await challenge()).accepts[0], resourceUrl)!))))
      .toMatchObject({ state: 'SETTLING' });
    crash.mockRestore();

    await confirmOnChain(); // the broadcast landed
    const res = await send(header);
    expect(res.statusCode).toBe(200);
    expect(ops()).toEqual(['verify', 'settle']);
    expect(await store.listMachineRevenue()).toHaveLength(1);
  });

  it('recovers after a settle timeout from chain logs without calling settle again', async () => {
    const header = await signed();
    mocks.facilitator.mockImplementation(async (operation: string) => {
      if (operation === 'verify') return { isValid: true, payer };
      throw new Error('settle timed out');
    });
    const pending = await send(header);
    expect(pending.statusCode).toBe(202);
    expect(pending.body).toMatchObject({ status: 'PENDING', retry: { signNewPayment: false } });
    expect(pending.headers['PAYMENT-RESPONSE']).toBeUndefined();
    expect(await getAgentEconomyStore().listMachineRevenue()).toHaveLength(0);

    await confirmOnChain();
    expect((await send(header)).statusCode).toBe(200);
    expect(ops()).toEqual(['verify', 'settle']);
  });

  it('treats a verify timeout as an infrastructure error (thrown, so 503), not pending, then settles once', async () => {
    const store = getAgentEconomyStore();
    const header = await signed();
    mocks.facilitator.mockImplementationOnce(async () => { throw new Error('verify timed out'); });
    await expect(send(header)).rejects.toThrow('verify timed out');
    expect(count('settle')).toBe(0);
    expect(await store.listMachineRevenue()).toHaveLength(0);

    await confirmOnChain();
    const retry = await send(header);
    expect([200, 202]).toContain(retry.statusCode);
    expect((await send(header)).statusCode).toBe(200);
    expect(count('verify')).toBe(2);
    expect(count('settle')).toBe(1);
  });

  it('does not declare an unsettled intent expired until the chain is past validBefore, then never settles it', async () => {
    const store = getAgentEconomyStore();
    const header = await signed();
    mocks.facilitator.mockImplementation(async (operation: string) => {
      if (operation === 'verify') return { isValid: true, payer };
      throw new Error('settle timed out');
    });
    expect((await send(header)).statusCode).toBe(202);

    const later = Math.floor(Date.now() / 1000) + 200;
    vi.spyOn(Date, 'now').mockReturnValue(later * 1000);
    mocks.getBlock.mockImplementation(async ({ blockTag }) =>
      blockTag === 'finalized' ? { number: 41n } : { hash: blockHash, timestamp: BigInt(later - 150) });
    expect((await send(header)).statusCode).toBe(202); // chain not yet past validBefore: still pending

    mocks.getBlock.mockImplementation(async ({ blockTag }) =>
      blockTag === 'finalized' ? { number: 41n } : { hash: blockHash, timestamp: BigInt(later) });
    const expired = await send(header);
    expect(expired.statusCode).toBe(402);
    expect(await store.listMachineRevenue()).toHaveLength(0);
    expect((await send(header)).statusCode).toBe(402);
    expect(ops()).toEqual(['verify', 'settle']);
  });
});

describe('x402 transactional outbox acknowledgement', () => {
  async function deliverOnce() {
    const header = await signed();
    await confirmOnChain();
    await send(header);
    await send(header);
    return getAgentEconomyStore();
  }

  it('has no approved downstream target, so events stay pending', async () => {
    const store = await deliverOnce();
    expect(getApprovedX402OutboxAdapter()).toBeNull();
    expect(await dispatchPendingX402Outbox(store)).toMatchObject({ pending: 1, acknowledged: 0, noAdapter: true });
    expect(await listPendingX402Outbox(store)).toHaveLength(1);
  });

  it('marks an event processed only after a valid idempotent downstream acknowledgement', async () => {
    const store = await deliverOnce();
    const [event] = await listPendingX402Outbox(store);

    await dispatchPendingX402Outbox(store, { deliver: async () => { throw new Error('downstream down'); } });
    await dispatchPendingX402Outbox(store, { deliver: async () => ({ acknowledged: false } as never) });
    await dispatchPendingX402Outbox(store, { deliver: async () => ({ acknowledged: true, ackId: 'a1', idempotencyKey: 'wrong' }) });
    await dispatchPendingX402Outbox(store, { deliver: async () => ({ acknowledged: true, ackId: '', idempotencyKey: event.outboxId }) });
    const stillPending = await listPendingX402Outbox(store);
    expect(stillPending).toHaveLength(1);
    expect(stillPending[0]).toMatchObject({ status: 'PENDING', attemptCount: 4 });
    expect(stillPending[0].ackId).toBeUndefined();

    const deliver = vi.fn(async (item: typeof event) => ({ acknowledged: true as const, ackId: 'ack_1', idempotencyKey: item.outboxId }));
    expect(await dispatchPendingX402Outbox(store, { deliver })).toMatchObject({ acknowledged: 1, failed: 0 });
    expect(await listPendingX402Outbox(store)).toHaveLength(0);
    expect(await store.getOutbox(event.outboxId)).toMatchObject({ status: 'COMPLETED', ackId: 'ack_1', attemptCount: 5 });
    await dispatchPendingX402Outbox(store, { deliver });
    expect(deliver).toHaveBeenCalledTimes(1);
  });
});

describe('x402 launch scope', () => {
  it('stays JSON-only: other capabilities are not exposed and never reach the facilitator', async () => {
    for (const other of ['gxeon_csv_audit_v1', 'gxeon_url_verify_v1', 'gxeon_api_health_v1']) {
      const res = await handleX402CapabilityExecution({
        serviceId: other, resourceUrl: 'https://example.com/x402/x', input: {}, headers: { 'PAYMENT-SIGNATURE': 'x' },
      });
      expect(res.statusCode).toBe(404);
    }
    expect(mocks.facilitator).not.toHaveBeenCalled();
    expect(describeX402Service(serviceId, resourceUrl)).not.toBeNull();
  });
});

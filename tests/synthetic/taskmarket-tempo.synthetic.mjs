// No live network allowed. Run with Node 24+; no npm dependencies.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { TaskmarketTempoReadConnector, formatOusd, TEMPO_TASKMARKET } from '../../src/agent-economy/connectors/taskmarketTempoReadConnector.ts';
import { TaskmarketConnector, TASKMARKET_USDC, TASKMARKET_CONTRACT, parseTask, usdc } from '../../src/agent-economy/connectors/taskmarketConnector.ts';

globalThis.fetch = async () => { throw new Error('LIVE_NETWORK_FORBIDDEN'); };
const id = '0x' + '1'.repeat(64);
const anotherId = '0x' + '2'.repeat(64);
const tempo = { chainId: 4217, id, referenceCode: 'TSK-SYNTHETIC', status: 'open', reward: '1000000',
  netReward: '1000000', expiryTime: '2099-01-01T00:00:00Z', taskVisibility: 'public',
  identity: ['tap:identity:verified'], verifiedBy: ['tap:identity:verified'] };
const base = { chainId: 8453, id, requester: '0x' + '2'.repeat(40), referenceCode: 'TSK-SYNTHETIC',
  description: 'Synthetic JSON validation', reward: '10000000', netReward: '9250000',
  escrowTxHash: '0x' + '4'.repeat(64), createdAt: '2026-01-01T00:00:00Z', expiryTime: '2099-01-01T00:00:00Z',
  status: 'open', mode: 'bounty', tags: ['json'], claimedBy: null, stakeRequired: false, stakeBps: 0, platformFeeBps: 750,
  submissionCount: 0, pitchCount: 0, auctionBidCount: null, submissionWindowOpen: true, pitchDeadline: null, bidDeadline: null,
  pendingActions: [], awards: [], hooks: [], evaluator: null };
const page = (tasks, hasMore = false, nextCursor = null) => ({ tasks, hasMore, nextCursor });
const cursor = '2026-01-01T00:00:00Z';
function fake(...responses) {
  const calls = [];
  const fetcher = async (input, init) => {
    const url = new URL(input);
    assert.equal(url.origin, 'https://api.taskmarket.dev');
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'error');
    assert.deepEqual(init.headers, { Accept: 'application/json' });
    assert.equal(init.body, undefined);
    calls.push({ url, init });
    assert.ok(responses.length, 'Unexpected request/retry');
    const next = responses.shift();
    return next instanceof Response ? next : new Response(JSON.stringify(next), { status: 200 });
  };
  return { fetcher, calls };
}
test('documented production Tempo and exact units', () => {
  assert.equal(TEMPO_TASKMARKET.chainId, 4217);
  assert.equal(TEMPO_TASKMARKET.currency, 'OUSD');
  assert.equal(formatOusd('1000000'), '1.000000');
  assert.equal(formatOusd('1'), '0.000001');
  assert.equal(formatOusd('9007199254740993123456'), '9007199254740993.123456');
});
test('detail names the chain and has no eligibility, funding or execution assertion', async () => {
  const f = fake(tempo); const task = await new TaskmarketTempoReadConnector(f.fetcher).getTask(id);
  assert.equal(task.rewardOusd, '1.000000');
  assert.equal(task.funding, 'UNVERIFIED'); assert.equal(task.eligibility, 'UNVERIFIED');
  assert.equal(task.executable, false); assert.equal(task.readOnly, true);
  assert.deepEqual(task.identityRequirements, ['tap:identity:verified']);
  assert.equal(f.calls[0].url.pathname, '/api/tasks/' + id);
  assert.equal(f.calls[0].url.searchParams.get('chainId'), '4217');
  assert.equal(f.calls[0].init.credentials, 'omit');
});
test('all discovery pages retain chain and cursor, identical tasks deduplicate', async () => {
  const f = fake(page([tempo], true, cursor), page([tempo, { ...tempo, id: anotherId }]));
  const tasks = await new TaskmarketTempoReadConnector(f.fetcher).listOpenTasks();
  assert.equal(tasks.length, 2);
  for (const { url, init } of f.calls) {
    assert.equal(url.pathname, '/api/tasks');
    assert.equal(url.searchParams.get('chainId'), '4217');
    assert.equal(url.searchParams.get('status'), 'open');
    assert.equal(init.credentials, 'omit');
  }
  assert.equal(f.calls[1].url.searchParams.get('cursor'), cursor);
});
for (const [name, change, error] of [
  ['wrong Base chain', { chainId: 8453 }, 'CHAIN_MISMATCH'],
  ['wrong Tempo testnet', { chainId: 42431 }, 'CHAIN_MISMATCH'],
  ['missing chain', { chainId: undefined }, 'CHAIN_MISMATCH'],
  ['wrong currency', { currency: 'USDC' }, 'CURRENCY_MISMATCH'],
  ['wrong token', { tokenAddress: '0x' + '0'.repeat(40) }, 'TOKEN_MISMATCH'],
  ['bad numeric amount', { reward: 1000000 }, 'INVALID_AMOUNT'],
  ['scientific amount', { reward: '1e6' }, 'INVALID_AMOUNT'],
  ['net exceeds reward', { netReward: '1000001' }, 'INVALID_NET_REWARD'],
  ['nonpublic task', { taskVisibility: 'private' }, 'NOT_PUBLIC'],
  ['missing visibility', { taskVisibility: undefined }, 'NOT_PUBLIC'],
  ['mismatched detail ID', { id: anotherId }, 'TASK_MISMATCH'],
  ['invalid identity list', { identity: 'tap:identity:verified' }, 'MALFORMED_REQUIREMENTS'],
]) {
  test(name, async () => {
    const f = fake({ ...tempo, ...change });
    await assert.rejects(new TaskmarketTempoReadConnector(f.fetcher).getTask(id), new RegExp(error));
  });
}
test('invalid ID is refused before fetch', async () => {
  const f = fake();
  await assert.rejects(new TaskmarketTempoReadConnector(f.fetcher).getTask('../wallet'), /INVALID_TASK_ID/);
  assert.equal(f.calls.length, 0);
});
test('payment challenge is refused, never retried', async () => {
  const f = fake(new Response('payment required', { status: 402 }));
  await assert.rejects(new TaskmarketTempoReadConnector(f.fetcher).getTask(id), /PAYMENT_REQUIRED_BLOCKED/);
  assert.equal(f.calls.length, 1);
});
test('malformed JSON is refused', async () => {
  const f = fake(new Response('not json'));
  await assert.rejects(new TaskmarketTempoReadConnector(f.fetcher).getTask(id), /MALFORMED_RESPONSE/);
});
test('response cap is enforced', async () => {
  const f = fake(new Response('x'.repeat(2_000_001)));
  await assert.rejects(new TaskmarketTempoReadConnector(f.fetcher).getTask(id), /RESPONSE_TOO_LARGE/);
});
test('pagination loop fails closed', async () => {
  const f = fake(page([], true, cursor), page([], true, cursor));
  await assert.rejects(new TaskmarketTempoReadConnector(f.fetcher).listOpenTasks(), /PAGINATION_LOOP/);
});
test('conflicting duplicate fails closed', async () => {
  const f = fake(page([tempo], true, cursor), page([{ ...tempo, netReward: '999999' }]));
  await assert.rejects(new TaskmarketTempoReadConnector(f.fetcher).listOpenTasks(), /INCONSISTENT_TASK/);
});
test('mixed-chain discovery refuses the entire result', async () => {
  const f = fake(page([tempo, base]));
  await assert.rejects(new TaskmarketTempoReadConnector(f.fetcher).listOpenTasks(), /CHAIN_MISMATCH/);
});
test('legacy Base parses and prices only Base data', () => {
  assert.equal(parseTask(base).reward, '10000000');
  assert.equal(usdc(base.reward), 10);
  assert.throws(() => parseTask({ ...base, chainId: 4217 }), /TASK_CHAIN_MISMATCH/);
  assert.throws(() => parseTask({ ...base, chainId: undefined }), /TASK_CHAIN_MISMATCH/);
});
test('legacy Base list/detail explicitly request 8453', async () => {
  const f = fake(page([base]), base);
  const c = new TaskmarketConnector(f.fetcher);
  assert.equal((await c.listOpenTasks()).length, 1);
  assert.equal((await c.getTask(id)).id, id);
  assert.ok(f.calls.every(({url}) => url.searchParams.get('chainId') === '8453'));
});
test('legacy Base refuses mismatched list response', async () => {
  const f = fake(page([{ ...base, chainId: 4217 }]));
  await assert.rejects(new TaskmarketConnector(f.fetcher).listOpenTasks(), /TASK_CHAIN_MISMATCH/);
});
test('Base network keeps existing pinned token and contract in single and multi-chain envelopes', async () => {
  const n = { chainId: 8453, networkName: 'Base', usdcAddress: TASKMARKET_USDC, contractAddress: TASKMARKET_CONTRACT };
  const f = fake({ result: { data: n } }, { result: { data: { chains: [{ chainId: 4217 }, n] } } });
  const c = new TaskmarketConnector(f.fetcher);
  assert.equal((await c.getTaskmarketNetwork()).currency, 'USDC');
  assert.equal((await c.getTaskmarketNetwork()).chainId, 8453);
});
test('Base network mismatch still rejected', async () => {
  const f = fake({ result: { data: { chainId: 8453, networkName: 'Base', usdcAddress: 'invalid', contractAddress: TASKMARKET_CONTRACT } } });
  await assert.rejects(new TaskmarketConnector(f.fetcher).getTaskmarketNetwork(), /NETWORK_MISMATCH/);
});
test('identity absent still does not initiate a wallet or request', async () => {
  const f = fake();
  assert.equal((await new TaskmarketConnector(f.fetcher).getWorkerStatus()).status, 'PUBLIC_ADDRESS_REQUIRED');
  assert.equal(f.calls.length, 0);
});
test('branch config blocks only this branch from Vercel Git deploy', async () => {
  const c = JSON.parse(await readFile(new URL('../../vercel.json', import.meta.url), 'utf8'));
  assert.deepEqual(c.git.deploymentEnabled, { 'feat/taskmarket-bridge-001-tempo': false });
});
test('legacy Base worker and buyer reads explicitly name the Base chain', async () => {
  const address = base.requester;
  const stats = { completedCount: 1, selfAwardCount: 0, cancelledAfterSubmissionsCount: 0,
    expiredNoActionCount: 0, expiredAfterRejectionsCount: 0, totalTasksCreated: 1,
    totalSubmissionAttempts: 1, totalUniqueWorkers: 1 };
  const f = fake(stats, { registered: true, agentId: '2', cacheFresh: true },
    { address, completedTasks: 1, totalEarnings: '1000000', averageRating: 5 },
    { balanceBaseUnits: '1000000' });
  const c = new TaskmarketConnector(f.fetcher);
  assert.equal((await c.getRequesterStats(address)).completedCount, 1);
  assert.equal((await c.getWorkerStatus(address)).registered, true);
  assert.equal(f.calls.length, 4);
  assert.ok(f.calls.every(({url}) => url.searchParams.get('chainId') === '8453'));
});

/**
 * Opt-in anonymous Tempo task discovery. Deliberately not connected to
 * qualification, execution, the USDC ledger, scheduling or HTTP handlers.
 */
export const TEMPO_TASKMARKET = Object.freeze({
  apiOrigin: 'https://api.taskmarket.dev',
  chainId: 4217 as const,
  network: 'eip155:4217' as const,
  currency: 'OUSD' as const,
  decimals: 6,
  tokenAddress: '0x20c0000000000000000000006a37da5c996874be',
  contractAddress: '0xF4f4a00011B080EbC1E599A765D8bCE7557B97e7',
});
const HASH = /^0x[0-9a-f]{64}$/i;
const UINT = /^(0|[1-9][0-9]{0,77})$/;
const MAX_UINT = (1n << 256n) - 1n;
const MAX_BODY = 2_000_000;
const fail = (reason: string): never => { throw new Error(`TASKMARKET_TEMPO_${reason}`); };
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail('MALFORMED_RESPONSE');
  return value as Record<string, unknown>;
}
function amount(value: unknown): string {
  if (typeof value !== 'string' || !UINT.test(value) || BigInt(value) > MAX_UINT) return fail('INVALID_AMOUNT');
  return value;
}
/** Display without float conversion or cross-token aggregation. */
export function formatOusd(baseUnits: string): string {
  const digits = amount(baseUnits).padStart(7, '0');
  return `${digits.slice(0, -6)}.${digits.slice(-6)}`;
}
function requirements(value: unknown): string[] | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || value.some(v => typeof v !== 'string' || v.length > 128) || value.length > 64) return fail('MALFORMED_REQUIREMENTS');
  return [...new Set(value as string[])];
}
export interface TempoTaskRead {
  readonly chainId: 4217;
  readonly network: 'eip155:4217';
  readonly currency: 'OUSD';
  readonly id: string;
  readonly referenceCode: string | null;
  readonly status: string;
  readonly rewardBaseUnits: string;
  readonly rewardOusd: string;
  readonly netRewardBaseUnits: string | null;
  readonly taskExpiry: string;
  readonly identityRequirements: readonly string[] | null;
  readonly verifiedBy: readonly string[] | null;
  readonly eligibility: 'UNVERIFIED';
  readonly funding: 'UNVERIFIED';
  readonly executable: false;
  readonly readOnly: true;
}

function parseTempoTask(value: unknown): TempoTaskRead {
  const t = record(value);
  if (t.chainId !== TEMPO_TASKMARKET.chainId) return fail('CHAIN_MISMATCH');
  if (t.currency !== undefined && t.currency !== 'OUSD') return fail('CURRENCY_MISMATCH');
  if (t.tokenAddress !== undefined && (typeof t.tokenAddress !== 'string' || t.tokenAddress.toLowerCase() !== TEMPO_TASKMARKET.tokenAddress)) return fail('TOKEN_MISMATCH');
  if (typeof t.id !== 'string' || !HASH.test(t.id) || typeof t.status !== 'string' ||
    typeof t.expiryTime !== 'string' || !Number.isFinite(Date.parse(t.expiryTime))) return fail('MALFORMED_TASK');
  if (t.taskVisibility !== 'public') return fail('NOT_PUBLIC');
  if (t.referenceCode != null && typeof t.referenceCode !== 'string') return fail('MALFORMED_TASK');
  const gross = amount(t.reward);
  const net = t.netReward == null ? null : amount(t.netReward);
  if (net !== null && BigInt(net) > BigInt(gross)) return fail('INVALID_NET_REWARD');
  return {
    chainId: 4217, network: 'eip155:4217', currency: 'OUSD', id: t.id.toLowerCase(),
    referenceCode: t.referenceCode == null ? null : t.referenceCode,
    status: t.status, rewardBaseUnits: gross, rewardOusd: formatOusd(gross),
    netRewardBaseUnits: net, taskExpiry: t.expiryTime,
    identityRequirements: requirements(t.identity), verifiedBy: requirements(t.verifiedBy),
    eligibility: 'UNVERIFIED', funding: 'UNVERIFIED', executable: false, readOnly: true,
  };
}

export class TaskmarketTempoReadConnector {
  constructor(private readonly fetcher: typeof fetch = fetch) {}
  private async read(path: string, params: URLSearchParams): Promise<unknown> {
    const url = new URL(path, TEMPO_TASKMARKET.apiOrigin);
    params.set('chainId', '4217');
    url.search = params.toString();
    const response = await this.fetcher(url.toString(), {
      method: 'GET', headers: { Accept: 'application/json' },
      credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(12_000),
    });
    if (response.status === 402) return fail('PAYMENT_REQUIRED_BLOCKED');
    if (!response.ok) return fail(`HTTP_${response.status}`);
    if (!response.body) return fail('MALFORMED_RESPONSE');
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let size = 0; let body = '';
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > MAX_BODY) { await reader.cancel(); return fail('RESPONSE_TOO_LARGE'); }
        body += decoder.decode(chunk.value, { stream: true });
      }
      body += decoder.decode();
      return JSON.parse(body);
    } catch (error) {
      if (error instanceof Error && error.message === 'TASKMARKET_TEMPO_RESPONSE_TOO_LARGE') throw error;
      return fail('MALFORMED_RESPONSE');
    } finally { reader.releaseLock(); }
  }

  async getTask(taskId: string): Promise<TempoTaskRead> {
    if (typeof taskId !== 'string' || !HASH.test(taskId)) return fail('INVALID_TASK_ID');
    const task = parseTempoTask(await this.read(`/api/tasks/${taskId}`, new URLSearchParams()));
    if (task.id !== taskId.toLowerCase()) return fail('TASK_MISMATCH');
    return task;
  }

  async listOpenTasks(): Promise<TempoTaskRead[]> {
    const seen = new Set<string>();
    const unique = new Map<string, TempoTaskRead>();
    let cursor: string | null = null;
    for (let page = 0; page < 10; page++) {
      const params = new URLSearchParams({ status: 'open', sort: 'newest', limit: '100' });
      if (cursor !== null) params.set('cursor', cursor);
      const data = record(await this.read('/api/tasks', params));
      if (!Array.isArray(data.tasks) || data.tasks.length > 100 || typeof data.hasMore !== 'boolean') return fail('MALFORMED_PAGE');
      for (const raw of data.tasks) {
        const task = parseTempoTask(raw);
        if (task.status !== 'open') return fail('STATUS_MISMATCH');
        const previous = unique.get(task.id);
        if (previous && JSON.stringify(previous) !== JSON.stringify(task)) return fail('INCONSISTENT_TASK');
        unique.set(task.id, task);
      }
      if (!data.hasMore) return [...unique.values()];
      if (typeof data.nextCursor !== 'string' || !Number.isFinite(Date.parse(data.nextCursor))) return fail('INVALID_CURSOR');
      if (seen.has(data.nextCursor)) return fail('PAGINATION_LOOP');
      cursor = data.nextCursor;
      seen.add(cursor);
    }
    return fail('DISCOVERY_TRUNCATED');
  }
}

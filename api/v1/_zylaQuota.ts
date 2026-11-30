import { createHash } from 'node:crypto';
import { FirestoreRestClient, isFirestoreRestConfigured } from '../../api/_firestoreRest.js';

const WINDOW_MS = 60_000;
const MAX_REQUESTS_PER_WINDOW = 60;
type QuotaRecord = { windowStart: number; count: number; updatedAt: string };
const memory = new Map<string, QuotaRecord>();

export type ZylaQuotaResult = { allowed: true } | { allowed: false; retryAfterSeconds: number };

export async function consumeZylaOriginQuota(originSecret: string): Promise<ZylaQuotaResult> {
  const originId = createHash('sha256').update(originSecret).digest('hex');
  const now = Date.now();
  const windowStart = Math.floor(now / WINDOW_MS) * WINDOW_MS;

  if (process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST)) {
    const current = memory.get(originId);
    const record = current?.windowStart === windowStart ? current : { windowStart, count: 0, updatedAt: new Date(now).toISOString() };
    if (record.count >= MAX_REQUESTS_PER_WINDOW) {
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((windowStart + WINDOW_MS - now) / 1000)) };
    }
    memory.set(originId, { ...record, count: record.count + 1, updatedAt: new Date(now).toISOString() });
    return { allowed: true };
  }

  if (!isFirestoreRestConfigured()) throw new Error('Durable quota storage is not configured');
  const client = new FirestoreRestClient();
  for (let attempt = 0; attempt < 8; attempt++) {
    const existing = await client.get<QuotaRecord>('zyla_origin_quotas', originId);
    const active = existing?.data.windowStart === windowStart
      ? existing.data
      : { windowStart, count: 0, updatedAt: new Date(now).toISOString() };
    if (active.count >= MAX_REQUESTS_PER_WINDOW) {
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((windowStart + WINDOW_MS - now) / 1000)) };
    }
    const next: QuotaRecord = {
      windowStart,
      count: active.count + 1,
      updatedAt: new Date(now).toISOString(),
    };
    const write = client.makeUpdateWrite('zyla_origin_quotas', originId, next,
      existing?.updateTime ? { updateTime: existing.updateTime } : { exists: false });
    if (await client.conditionalCommit([write]) === 'COMMITTED') return { allowed: true };
  }
  throw new Error('Atomic Zyla quota reservation conflicted repeatedly');
}

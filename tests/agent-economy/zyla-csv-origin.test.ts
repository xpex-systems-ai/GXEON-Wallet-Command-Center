import { afterEach, describe, expect, it, vi } from 'vitest';
import handler from '../../api/v1/services.js';

const secret = 'synthetic-preview-key-for-local-tests';
const csv = { csv: 'id,name\n1,Ana\n2,', hasHeader: true };

async function invoke(url: string, method: string, key?: string, body: unknown = csv) {
  const headers = new Map<string, string>();
  const res = { statusCode: 0, setHeader: headers.set.bind(headers), end: vi.fn() };

  await handler({ method, url, headers: key ? { 'x-origin-key': key } : {}, body }, res);

  return { status: res.statusCode, headers, body: JSON.parse(res.end.mock.calls[0][0]) };
}

afterEach(() => vi.unstubAllEnvs());

describe('Zyla CSV Audit origin', () => {
  it('returns the synthetic audit through the rewritten services route', async () => {
    vi.stubEnv('ZYLA_CSV_ORIGIN_SECRET', secret);
    const result = await invoke('/api/v1/services?view=zyla-csv-audit', 'POST', secret);

    expect(result.status).toBe(200);
    expect(result.headers.get('Cache-Control')).toBe('no-store');
    expect(result.body.qualityPass).toBe(false);
    expect(result.body.results[0].emptyCells).toBe(1);
  });

  it('requires a configured secret and rejects unauthorized calls', async () => {
    vi.stubEnv('ZYLA_CSV_ORIGIN_SECRET', '');
    expect((await invoke('/api/zyla-csv-audit', 'POST')).status).toBe(503);

    vi.stubEnv('ZYLA_CSV_ORIGIN_SECRET', secret);
    expect((await invoke('/api/zyla-csv-audit', 'POST')).status).toBe(401);
    expect((await invoke('/api/zyla-csv-audit', 'POST', 'incorrect')).status).toBe(401);
  });

  it('only accepts POST and rejects invalid CSV requests', async () => {
    vi.stubEnv('ZYLA_CSV_ORIGIN_SECRET', secret);
    const method = await invoke('/api/zyla-csv-audit', 'GET');
    expect(method.status).toBe(405);
    expect(method.headers.get('Allow')).toBe('POST');
    expect((await invoke('/api/zyla-csv-audit', 'POST', secret, {})).status).toBe(400);
  });

  it('enforces a shared per-origin quota and returns Retry-After after 60 requests', async () => {
    const quotaSecret = 'synthetic-independent-origin-key-for-quota-test';
    vi.stubEnv('ZYLA_CSV_ORIGIN_SECRET', quotaSecret);
    for (let i = 0; i < 60; i++) {
      const result = await invoke('/api/zyla-csv-audit', 'POST', quotaSecret);
      expect(result.status).toBe(200);
    }
    const limited = await invoke('/api/zyla-csv-audit', 'POST', quotaSecret);
    expect(limited.status).toBe(429);
    expect(limited.body.error).toBe('RATE_LIMITED');
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0);
  });

  it('rejects an oversized request before JSON parsing or worker execution', async () => {
    vi.stubEnv('ZYLA_CSV_ORIGIN_SECRET', secret);
    const oversizedBody = JSON.stringify({ csv: 'x'.repeat(600 * 1024) });
    const result = await invoke('/api/zyla-csv-audit', 'POST', secret, oversizedBody);

    expect(result.status).toBe(413);
    expect(result.body.error).toBe('PAYLOAD_TOO_LARGE');
    expect(result.body.maxBytes).toBe(600 * 1024);
  });

  it('accepts a literal tab character as the CSV delimiter', async () => {
    vi.stubEnv('ZYLA_CSV_ORIGIN_SECRET', secret);
    const tabSeparated = {
      csv: 'id\tname\n1\tAna\n2\tBob\n',
      delimiter: '\t',
      hasHeader: true,
    };
    const result = await invoke('/api/zyla-csv-audit', 'POST', secret, tabSeparated);

    expect(result.status).toBe(200);
    expect(result.body.qualityPass).toBe(true);
    expect(result.body.results[0].delimiter).toBe('\t');
    expect(result.body.results[0].columnCount).toBe(2);
  });

});

import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import handler from '../../api/x402.js';

function invoke(method: string) {
  const headers: Record<string, string> = {};
  const res = { statusCode: 0, setHeader: (k: string, v: string) => { headers[k] = v; }, end: vi.fn() };
  return Promise.resolve(handler({ method, url: '/api/x402?path=json-validate-demo', headers: {} }, res)).then(() => ({ status: res.statusCode, headers, body: JSON.parse(res.end.mock.calls[0][0]) }));
}

describe('JSON Validate preview evidence demo', () => {
  afterEach(() => vi.unstubAllEnvs());
  it('runs fixed fixtures and emits deterministic non-financial evidence', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview');
    const first = await invoke('GET');
    expect(first.status).toBe(200);
    expect(first.headers['Cache-Control']).toBe('no-store');
    expect(first.body.cases.map((c: { result: { valid: boolean } }) => c.result.valid)).toEqual([true,false,false,false,true]);
    expect(first.body.passed).toBe(true);
    expect(first.body.paymentExecuted).toBe(false);
    const { evidenceHash, paymentExecuted, ...evidence } = first.body;
    expect(paymentExecuted).toBe(false);
    expect(evidenceHash).toBe(createHash('sha256').update(JSON.stringify(evidence)).digest('hex'));
    expect((await invoke('GET')).body).toEqual(first.body);
  });
  it('rejects non-GET requests and disables the route outside preview', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview');
    expect((await invoke('POST')).status).toBe(405);
    vi.stubEnv('VERCEL_ENV', 'production');
    expect((await invoke('GET')).status).toBe(404);
    vi.stubEnv('VERCEL_ENV', '');
    expect((await invoke('GET')).status).toBe(404);
  });
});

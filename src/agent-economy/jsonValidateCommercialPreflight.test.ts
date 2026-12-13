import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import handler from '../../api/x402.js';
import { JsonValidatePostgresAdapter } from './jsonValidatePostgres.js';
import { probeOfficialJsonValidateBinding } from './jsonValidateOfficialBinding.js';
import { getX402Readiness } from './x402/readiness.js';
import { handleX402CapabilityExecution } from './x402/middleware.js';

vi.mock('./jsonValidatePostgres.js', () => ({
  JsonValidatePostgresAdapter: vi.fn(),
}));
vi.mock('./jsonValidateOfficialBinding.js', () => ({ probeOfficialJsonValidateBinding: vi.fn() }));
vi.mock('./x402/readiness.js', () => ({ getX402Readiness: vi.fn() }));
vi.mock('./x402/middleware.js', () => ({ handleX402CapabilityExecution: vi.fn() }));

function response() {
  return { setHeader: vi.fn(), statusCode: 0, body: '', end: vi.fn(function(this: {body:string}, body: string) { this.body = body; }) };
}

describe('JSON Validate commercial preflight', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'feat/json-validate-postgres-migration-blueprint');
    vi.stubEnv('JSON_VALIDATE_POSTGRES_PAYMENT_PILOT', 'false');
    vi.mocked(JsonValidatePostgresAdapter).mockImplementation(function() {
      return { health: vi.fn().mockResolvedValue({ database: 'postgresql', ready: true }) } as unknown as JsonValidatePostgresAdapter;
    });
    vi.mocked(getX402Readiness).mockResolvedValue({ enabled: false, error: 'TREASURY_NOT_CONFIGURED', reason: 'No verified treasury' });
  });
  afterEach(() => vi.unstubAllEnvs());
  it('requires a dedicated token before reading financial evidence', async () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('JSON_VALIDATE_CASH_EVIDENCE_TOKEN', 't'.repeat(40));
    for (const authorization of [undefined, 'Bearer wrong']) {
      const res = response();
      await handler({ method: 'GET', url: '/x402/json-validate-cash-evidence', headers: { authorization } }, res);
      expect(res.statusCode).toBe(401);
    }
    expect(JsonValidatePostgresAdapter).not.toHaveBeenCalled();
  });
  it('returns only authenticated read-only evidence, never an acceptance claim', async () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    const token = 't'.repeat(40);
    vi.stubEnv('JSON_VALIDATE_CASH_EVIDENCE_TOKEN', token);
    const page = { serviceId: 'gxeon_json_validate_v1', source: 'json_validate_postgresql',
      cashEngineAcceptance: 'NOT_VERIFIED', nextCursor: 'rev_1', records: [{ revenueId: 'rev_1', locallyLinked: true }] };
    const cashEvidence = vi.fn().mockResolvedValue(page);
    vi.mocked(JsonValidatePostgresAdapter).mockImplementation(function() {
      return { health: vi.fn().mockResolvedValue({ ready: true }), cashEvidence } as unknown as JsonValidatePostgresAdapter;
    });
    const res = response();
    await handler({ method: 'GET', url: '/api/x402?path=json-validate-cash-evidence&limit=10&after=rev_0',
      headers: { authorization: 'Bearer ' + token } }, res);
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ ...page, reconciliation: 'PENDING_INDEPENDENT_ACCEPTANCE' });
    expect(cashEvidence).toHaveBeenCalledWith(10, 'rev_0');
    expect(handleX402CapabilityExecution).not.toHaveBeenCalled();
  });
  it('rejects invalid pagination and write methods without touching the store', async () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    const token = 't'.repeat(40);
    vi.stubEnv('JSON_VALIDATE_CASH_EVIDENCE_TOKEN', token);
    for (const [method, suffix, status] of [['GET','?limit=101',400],['GET','?limit=1&limit=2',400],['POST','',405]] as const) {
      const res = response();
      await handler({ method, url: '/x402/json-validate-cash-evidence' + suffix,
        headers: { authorization: 'Bearer ' + token } }, res);
      expect(res.statusCode).toBe(status);
    }
    expect(JsonValidatePostgresAdapter).not.toHaveBeenCalled();
  });
  it('fails closed when the evidence source is unavailable', async () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    const token = 't'.repeat(40);
    vi.stubEnv('JSON_VALIDATE_CASH_EVIDENCE_TOKEN', token);
    vi.mocked(JsonValidatePostgresAdapter).mockImplementation(function() {
      return { health: vi.fn().mockRejectedValue(new Error('private database detail')) } as unknown as JsonValidatePostgresAdapter;
    });
    const res = response();
    await handler({ method: 'GET', url: '/x402/json-validate-cash-evidence', headers: { authorization: 'Bearer ' + token } }, res);
    expect(res.statusCode).toBe(503);
    expect(JSON.parse(res.body)).toEqual({ error: 'EVIDENCE_SOURCE_UNAVAILABLE' });
  });
  it('routes Production health only to the official read-only binding', async () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.mocked(probeOfficialJsonValidateBinding).mockResolvedValue({
      databaseReady: true, paymentReady: false, binding: 'OFFICIAL_READ_ONLY',
    });
    const res = response();
    await handler({ method: 'GET', url: '/x402/json-validate?health=1' }, res);
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ databaseReady: true, paymentReady: false, binding: 'OFFICIAL_READ_ONLY' });
    expect(probeOfficialJsonValidateBinding).toHaveBeenCalledOnce();
    expect(JsonValidatePostgresAdapter).not.toHaveBeenCalled();
    expect(getX402Readiness).not.toHaveBeenCalled();
    expect(handleX402CapabilityExecution).not.toHaveBeenCalled();
  });
  it('reports Production authentication failure without financial fallback', async () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.mocked(probeOfficialJsonValidateBinding).mockResolvedValue({
      databaseReady: false, paymentReady: false, binding: 'BLOCKED', diagnostic: 'SERVER_CREDENTIAL_MISSING',
    });
    const res = response();
    await handler({ method: 'GET', url: '/x402/json-validate?health=1' }, res);
    expect(res.statusCode).toBe(503);
    expect(JSON.parse(res.body)).toMatchObject({ databaseReady: false, paymentReady: false, diagnostic: 'SERVER_CREDENTIAL_MISSING' });
    expect(JsonValidatePostgresAdapter).not.toHaveBeenCalled();
    expect(handleX402CapabilityExecution).not.toHaveBeenCalled();
  });
  it('blocks Preview evidence even with a configured token', async () => {
    const token = 't'.repeat(40);
    vi.stubEnv('JSON_VALIDATE_CASH_EVIDENCE_TOKEN', token);
    const res = response();
    await handler({ method: 'GET', url: '/x402/json-validate-cash-evidence', headers: { authorization: 'Bearer ' + token } }, res);
    expect(res.statusCode).toBe(404);
    expect(JsonValidatePostgresAdapter).not.toHaveBeenCalled();
  });
  it('does not expose another service through the isolated migration branch', async () => {
    const res = response();
    await handler({ method: 'POST', url: '/x402/csv-audit', headers: {} }, res);
    expect(res.statusCode).toBe(503);
    expect(JSON.parse(res.body).error).toBe('JSON_VALIDATE_PILOT_SCOPE_ONLY');
    expect(handleX402CapabilityExecution).not.toHaveBeenCalled();
  });
  it('blocks signed CSV recovery on every deployed Preview branch', async () => {
    vi.stubEnv('VERCEL_GIT_COMMIT_REF', 'fix/mission-009-postgres-convergence');
    for (const url of ['/x402/csv-audit', '/api/x402?path=csv-audit']) {
      const res = response();
      await handler({ method: 'POST', url, headers: { 'payment-signature': 'synthetic' } }, res);
      expect(res.statusCode).toBe(503);
      expect(JSON.parse(res.body).error).toBe('JSON_VALIDATE_PILOT_SCOPE_ONLY');
    }
    expect(handleX402CapabilityExecution).not.toHaveBeenCalled();
    expect(JsonValidatePostgresAdapter).not.toHaveBeenCalled();
  });
  it('rejects conflicting path aliases before any payment or store call', async () => {
    vi.stubEnv('JSON_VALIDATE_POSTGRES_PAYMENT_PILOT', 'true');
    for (const url of [
      '/x402/json-validate?path=csv-audit',
      '/x402/csv-audit?path=json-validate',
      '/api/x402?path=json-validate&path=csv-audit',
    ]) {
      const res = response();
      await handler({ method: 'POST', url, headers: {} }, res);
      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body).error).toBe('AMBIGUOUS_RESOURCE_PATH');
    }
    expect(JsonValidatePostgresAdapter).not.toHaveBeenCalled();
    expect(handleX402CapabilityExecution).not.toHaveBeenCalled();
  });

  it('does not activate the production pilot with the commercial flag off', async () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    const res = response();
    await handler({ method: 'POST', url: '/x402/json-validate-pilot', headers: {} }, res);
    expect(res.statusCode).toBe(503);
    expect(JSON.parse(res.body).error).toBe('CONTROLLED_PILOT_DISABLED');
    expect(JsonValidatePostgresAdapter).not.toHaveBeenCalled();
    expect(handleX402CapabilityExecution).not.toHaveBeenCalled();
  });
  it('blocks the enabled production pilot before any database or payment call when evidence auth is missing', async () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('JSON_VALIDATE_POSTGRES_PAYMENT_PILOT', 'true');
    for (const token of ['', 'short', ' '.repeat(40)]) {
      vi.stubEnv('JSON_VALIDATE_CASH_EVIDENCE_TOKEN', token);
      const res = response();
      await handler({ method: 'POST', url: '/x402/json-validate-pilot', headers: {} }, res);
      expect(res.statusCode).toBe(503);
      expect(JSON.parse(res.body).error).toBe('CONTROLLED_PILOT_EVIDENCE_NOT_CONFIGURED');
    }
    expect(JsonValidatePostgresAdapter).not.toHaveBeenCalled();
    expect(handleX402CapabilityExecution).not.toHaveBeenCalled();
  });

  it('never opens the production pilot from Preview even when the flag is true', async () => {
    vi.stubEnv('JSON_VALIDATE_POSTGRES_PAYMENT_PILOT', 'true');
    const res = response();
    await handler({ method: 'POST', url: '/x402/json-validate-pilot', headers: {} }, res);
    expect(res.statusCode).toBe(503);
    expect(JSON.parse(res.body).error).toBe('CONTROLLED_PILOT_DISABLED');
    expect(JsonValidatePostgresAdapter).not.toHaveBeenCalled();
    expect(handleX402CapabilityExecution).not.toHaveBeenCalled();
  });
  it('never settles a real payment from the migration Preview even if the flag is on', async () => {
    vi.stubEnv('JSON_VALIDATE_POSTGRES_PAYMENT_PILOT', 'true');
    const res = response();
    await handler({ method: 'POST', url: '/x402/json-validate', headers: { 'payment-signature': 'synthetic' } }, res);
    expect(res.statusCode).toBe(503);
    expect(JSON.parse(res.body).error).toBe('JSON_VALIDATE_PAYMENT_RUNTIME_NOT_READY');
    expect(JsonValidatePostgresAdapter).not.toHaveBeenCalled();
    expect(handleX402CapabilityExecution).not.toHaveBeenCalled();
  });
  it('does not issue a charge while the pilot is disabled', async () => {
    const res = response();
    await handler({ method: 'POST', url: '/x402/json-validate', headers: {} }, res);
    expect(res.statusCode).toBe(503);
    expect(handleX402CapabilityExecution).not.toHaveBeenCalled();
  });
  it('blocks Preview health and payment paths on any branch even with pilot flag on', async () => {
    vi.stubEnv('JSON_VALIDATE_POSTGRES_PAYMENT_PILOT', 'true');
    for (const branch of ['feat/json-validate-postgres-migration-blueprint', 'another-preview']) {
      vi.stubEnv('VERCEL_GIT_COMMIT_REF', branch);
      const res = response();
      await handler({ method: 'GET', url: '/x402/json-validate?health=1' }, res);
      expect(res.statusCode).toBe(503);
      expect(JSON.parse(res.body)).toEqual({
        databaseReady: false, paymentReady: false, binding: 'PREVIEW_OFFLINE',
        diagnostic: 'OFFICIAL_DATABASE_ACCESS_DISABLED',
      });
      const post = response();
      await handler({ method: 'POST', url: '/x402/json-validate', headers: { 'payment-signature': 'synthetic' } }, post);
      expect(post.statusCode).toBe(503);
    }
    expect(probeOfficialJsonValidateBinding).not.toHaveBeenCalled();
    expect(JsonValidatePostgresAdapter).not.toHaveBeenCalled();
    expect(getX402Readiness).not.toHaveBeenCalled();
    expect(handleX402CapabilityExecution).not.toHaveBeenCalled();
  });
});

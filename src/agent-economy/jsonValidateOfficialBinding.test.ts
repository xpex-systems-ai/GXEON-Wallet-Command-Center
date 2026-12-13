import { describe, expect, it, vi } from 'vitest';
import { probeOfficialJsonValidateBinding } from './jsonValidateOfficialBinding.js';

const env = {
  VERCEL_ENV: 'production',
  JSON_VALIDATE_POSTGRES_PAYMENT_PILOT: 'false',
  JSON_VALIDATE_PRODUCTION_PROJECT_REF: 'dujwusbdlsszfjbqifzo',
  JSON_VALIDATE_SUPABASE_URL: 'https://dujwusbdlsszfjbqifzo.supabase.co',
  JSON_VALIDATE_SUPABASE_SECRET_KEY: 'sb_secret_synthetic_fixture',
};
const healthy = {
  database: 'postgresql', schemaVersion: '20261211183000', pilotAmountAtomic: '1000',
  runtimeAvailable: true, reservationAvailable: true, rlsEnabled: true,
};

describe('official database binding: no funds, no financial adapter', () => {
  it('calls only the fixed health RPC and never reports payment readiness', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(healthy)));
    expect(await probeOfficialJsonValidateBinding(env, fetchImpl)).toEqual({
      databaseReady: true, paymentReady: false, binding: 'OFFICIAL_READ_ONLY',
    });
    expect(fetchImpl).toHaveBeenCalledOnce();
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(env.JSON_VALIDATE_SUPABASE_URL + '/rest/v1/rpc/json_validate_runtime_health');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBe('{}');
    expect(init?.redirect).toBe('error');
    expect(new Headers(init?.headers).get('apikey')).toBe(env.JSON_VALIDATE_SUPABASE_SECRET_KEY);
  });
  it('rejects every unsafe configuration before sending credentials', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const cases = [
      { VERCEL_ENV: 'preview' }, { VERCEL_ENV: 'development' }, { VERCEL_ENV: undefined },
      { JSON_VALIDATE_POSTGRES_PAYMENT_PILOT: 'true' }, { JSON_VALIDATE_POSTGRES_PAYMENT_PILOT: undefined },
      { JSON_VALIDATE_PRODUCTION_PROJECT_REF: '' }, { JSON_VALIDATE_PRODUCTION_PROJECT_REF: 'abcdefghijklmnopqrst' },
      { JSON_VALIDATE_SUPABASE_URL: 'https://evil.example' },
      { JSON_VALIDATE_SUPABASE_URL: env.JSON_VALIDATE_SUPABASE_URL + '.evil.example' },
      { JSON_VALIDATE_SUPABASE_URL: env.JSON_VALIDATE_SUPABASE_URL + '?redirect=evil' },
      { JSON_VALIDATE_SUPABASE_SECRET_KEY: undefined }, { JSON_VALIDATE_SUPABASE_SECRET_KEY: 'sb_publishable_test' },
    ];
    for (const overrides of cases) {
      expect(await probeOfficialJsonValidateBinding({ ...env, ...overrides }, fetchImpl))
        .toMatchObject({ databaseReady: false, paymentReady: false, binding: 'BLOCKED' });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it('sanitizes authentication failures and rejects incorrect schema and network errors', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('private response', { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ...healthy, rlsEnabled: false })))
      .mockRejectedValueOnce(new Error('private error'));
    expect(await probeOfficialJsonValidateBinding(env, fetchImpl)).toMatchObject({ diagnostic: 'RPC_AUTH_FAILED', paymentReady: false });
    expect(await probeOfficialJsonValidateBinding(env, fetchImpl)).toMatchObject({ diagnostic: 'SCHEMA_NOT_READY', paymentReady: false });
    expect(await probeOfficialJsonValidateBinding(env, fetchImpl)).toMatchObject({ diagnostic: 'RPC_UNAVAILABLE', paymentReady: false });
  });
});

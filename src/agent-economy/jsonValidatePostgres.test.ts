import { afterEach, describe, expect, it, vi } from 'vitest';
import { JsonValidatePostgresAdapter } from './jsonValidatePostgres.js';

afterEach(() => vi.unstubAllEnvs());

describe('JsonValidatePostgresAdapter', () => {
  it('fails closed when Preview credentials are absent', () => {
    vi.stubEnv('JSON_VALIDATE_SUPABASE_URL', '');
    vi.stubEnv('JSON_VALIDATE_SUPABASE_SECRET_KEY', '');
    expect(() => new JsonValidatePostgresAdapter()).toThrow('JSON_VALIDATE_POSTGRES_NOT_CONFIGURED');
  });

  it('rejects public keys for server-side financial persistence', () => {
    expect(() => new JsonValidatePostgresAdapter({
      url: 'https://dujwusbdlsszfjbqifzo.supabase.co',
      secretKey: 'sb_publishable_not-a-secret',
    })).toThrow('JSON_VALIDATE_REQUIRES_SERVER_SECRET_KEY_NOT_PUBLIC_KEY');
  });

  it('rejects unapproved project origins without sending a secret', () => {
    for (const url of [
      'https://evil.example',
      'https://other.supabase.co',
      'https://dujwusbdlsszfjbqifzo.supabase.co.evil.example',
      'https://user@dujwusbdlsszfjbqifzo.supabase.co',
      'https://dujwusbdlsszfjbqifzo.supabase.co/rest/v1',
      'https://dujwusbdlsszfjbqifzo.supabase.co?redirect=evil',
    ]) {
      expect(() => new JsonValidatePostgresAdapter({ url, secretKey: 'sb_secret_test' }))
        .toThrow('JSON_VALIDATE_SUPABASE_URL_INVALID');
    }
    expect(() => new JsonValidatePostgresAdapter({
      url: 'https://dujwusbdlsszfjbqifzo.supabase.co', secretKey: 'sb_secret_test',
    })).not.toThrow();
  });

  it('requires a separate explicitly approved Production project', () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    const config = { url: 'https://dujwusbdlsszfjbqifzo.supabase.co', secretKey: 'sb_secret_test' };
    vi.stubEnv('JSON_VALIDATE_PRODUCTION_PROJECT_REF', '');
    expect(() => new JsonValidatePostgresAdapter(config)).toThrow('JSON_VALIDATE_PRODUCTION_PROJECT_NOT_APPROVED');
    vi.stubEnv('JSON_VALIDATE_PRODUCTION_PROJECT_REF', 'dujwusbdlsszfjbqifzo');
    expect(() => new JsonValidatePostgresAdapter(config)).toThrow('JSON_VALIDATE_PRODUCTION_PROJECT_NOT_APPROVED');
    vi.stubEnv('JSON_VALIDATE_PRODUCTION_PROJECT_REF', 'abcdefghijklmnopqrst');
    expect(() => new JsonValidatePostgresAdapter(config)).toThrow('JSON_VALIDATE_SUPABASE_URL_INVALID');
    expect(() => new JsonValidatePostgresAdapter({
      ...config, url: 'https://abcdefghijklmnopqrst.supabase.co',
    })).not.toThrow();
  });

  it('blocks all privileged adapters in deployed Preview before any RPC', () => {
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('JSON_VALIDATE_PRODUCTION_PROJECT_REF', 'abcdefghijklmnopqrst');
    const fetchImpl = vi.fn<typeof fetch>();
    for (const ref of ['dujwusbdlsszfjbqifzo', 'abcdefghijklmnopqrst']) {
      for (const commercialPilot of [false, true]) {
        expect(() => new JsonValidatePostgresAdapter({
          url: 'https://' + ref + '.supabase.co', secretKey: 'sb_secret_test',
          fetchImpl, commercialPilot,
        })).toThrow('JSON_VALIDATE_PREVIEW_DATABASE_ACCESS_DISABLED');
      }
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('uses authenticated server RPC and preserves intent idempotency fields', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ id: 'intent-1', request_hash: 'hash-1' }), { status: 200 }),
    );
    const adapter = new JsonValidatePostgresAdapter({
      url: 'https://preview.supabase.co/',
      secretKey: 'sb_secret_preview_only',
      fetchImpl,
    });

    await adapter.reservePaymentIntent(
      { id: 'intent-1', requestHash: 'hash-1', firstBlock: '100' },
      { serviceId: 'gxeon_json_validate_v1' },
    );

    expect(fetchImpl).toHaveBeenCalledOnce();
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://preview.supabase.co/rest/v1/rpc/json_validate_reserve_payment_intent');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('apikey')).toBe('sb_secret_preview_only');
    expect(new Headers(init?.headers).has('authorization')).toBe(false);
    expect(init?.redirect).toBe('error');
    expect(JSON.parse(String(init?.body))).toMatchObject({
      p_id: 'intent-1',
      p_request_hash: 'hash-1',
      p_first_block: '100',
    });
  });

  it('accepts only the expected ready remote schema', async () => {
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        database: 'postgresql', schemaVersion: '20261211183000', pilotAmountAtomic: '1000',
        reservationAvailable: true, runtimeAvailable: true, rlsEnabled: true,
      })))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        database: 'postgresql', schemaVersion: '20261211183000', pilotAmountAtomic: '10000',
        reservationAvailable: true, runtimeAvailable: true, rlsEnabled: true,
      })));
    const adapter = new JsonValidatePostgresAdapter({
      url: 'https://preview.supabase.co', secretKey: 'sb_secret_preview_only', fetchImpl,
    });
    await expect(adapter.health()).resolves.toEqual({ database: 'postgresql', ready: true });
    await expect(adapter.health()).rejects.toThrow('JSON_VALIDATE_POSTGRES_SCHEMA_NOT_READY');
  });

  it('does not swallow database failures', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('private-database-detail', { status: 409 }),
    );
    const adapter = new JsonValidatePostgresAdapter({
      url: 'https://preview.supabase.co',
      secretKey: 'sb_secret_preview_only',
      fetchImpl,
    });
    await expect(adapter.bindVerifiedTransaction('intent-1', '0xabc'))
      .rejects.toThrow(/^JSON_VALIDATE_POSTGRES_RPC_JSON_VALIDATE_BIND_VERIFIED_TRANSACTION_FAILED_409$/);
  });
});

import { describe, expect, it } from 'vitest';
import { authorizationIdentityV2, transferEventIdentityV2 } from './authorizationIdentityV2.js';

const domain = { chainId: '8453', asset: '0x' + 'ab'.repeat(20),
  payer: '0x' + 'cd'.repeat(20), nonce: '0x' + 'ef'.repeat(32) };
const event = { chainId: '8453', txHash: '0x' + 'ab'.repeat(32), logIndex: 0 };

describe('Mission 012B identity contract (laboratory only)', () => {
  it('normalizes hex and produces a stable digest', () => {
    const upper = (s: string) => '0x' + s.slice(2).toUpperCase();
    const id = authorizationIdentityV2(domain);
    expect(id).toBe('db598de4d5fe2b7346a1103b3318d3639c4c01d2056550ea7469abdbf770aea6');
    expect(transferEventIdentityV2(event)).toBe('9e82824adc4140210a7eba3d8dbed392724883b6449818b116347064c4a6f080');
    expect(authorizationIdentityV2({ ...domain, asset: upper(domain.asset),
      payer: upper(domain.payer), nonce: upper(domain.nonce) })).toBe(id);
  });
  it('separates networks, assets, payers and nonces', () => {
    const ids = [domain, { ...domain, chainId: '1' },
      { ...domain, asset: '0x' + '11'.repeat(20) },
      { ...domain, payer: '0x' + '11'.repeat(20) },
      { ...domain, nonce: '0x' + '11'.repeat(32) }].map(authorizationIdentityV2);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it('rejects ambiguous or malformed identity inputs', () => {
    for (const chainId of ['0', '08453', '-1', '1e3', ' 1', '1\n', (1n << 256n).toString()]) {
      expect(() => authorizationIdentityV2({ ...domain, chainId })).toThrow();
    }
    expect(() => authorizationIdentityV2({ ...domain, nonce: '0x12' })).toThrow();
    expect(() => authorizationIdentityV2({ ...domain, asset: '0x' + 'zz'.repeat(20) })).toThrow();
  });
  it('distinguishes transfers within a single transaction and across networks', () => {
    const ids = [event, { ...event, logIndex: 1 },
      { ...event, chainId: '1' }].map(transferEventIdentityV2);
    expect(new Set(ids).size).toBe(ids.length);
    expect(transferEventIdentityV2(event)).not.toBe(authorizationIdentityV2(domain));
  });
  it('rejects invalid log indices and hashes', () => {
    for (const logIndex of [-1, 0.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => transferEventIdentityV2({ ...event, logIndex })).toThrow();
    }
    expect(() => transferEventIdentityV2({ ...event, txHash: '0x12' })).toThrow();
  });
});

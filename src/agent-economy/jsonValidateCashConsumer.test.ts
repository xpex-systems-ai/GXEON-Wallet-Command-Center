import { describe, expect, it, vi } from 'vitest';
import { scanJsonValidateCashEvidence } from './jsonValidateCashConsumer.js';
import type { CashChainReader } from './jsonValidateCashVerifier.js';

const recipient = '0x2222222222222222222222222222222222222222';
const token = 't'.repeat(40);
const reader: CashChainReader = { chainId: vi.fn(), receipt: vi.fn(), canonicalHash: vi.fn(), finalizedHeight: vi.fn() };
const config = { origin: 'https://gxeon-wallet-command-center.vercel.app', token, expectedRecipient: recipient, reader };
const page = (records: unknown[], nextCursor: string | null) => new Response(JSON.stringify({
  serviceId: 'gxeon_json_validate_v1', source: 'json_validate_postgresql',
  cashEngineAcceptance: 'NOT_VERIFIED', reconciliation: 'PENDING_INDEPENDENT_ACCEPTANCE', records, nextCursor,
}), { status: 200 });
const txHash = '0x' + 'a'.repeat(64);
describe('bounded Cash Engine evidence consumer', () => {
  it('returns an explicitly unreconciled empty scan only after a successful authenticated response', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(page([], null));
    expect(await scanJsonValidateCashEvidence({ ...config, fetchImpl })).toEqual({ scanned: 0, candidates: [], cashEngineAcceptance: 'NOT_VERIFIED' });
    expect(fetchImpl.mock.calls[0][0].pathname).toBe('/x402/json-validate-cash-evidence');
    expect(fetchImpl.mock.calls[0][1]).toMatchObject({ headers: { authorization: 'Bearer ' + token }, redirect: 'error' });
  });
  it('rejects authentication errors and malformed pages instead of reporting zero', async () => {
    await expect(scanJsonValidateCashEvidence({ ...config, fetchImpl: vi.fn().mockResolvedValue(new Response('', { status: 401 })) })).rejects.toThrow('CASH_SCAN_HTTP_401');
    await expect(scanJsonValidateCashEvidence({ ...config, fetchImpl: vi.fn().mockResolvedValue(page([], 'unexpected')) })).rejects.toThrow('CASH_SCAN_INVALID_CURSOR');
  });
  it('rejects duplicate transactions across pages', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(page([{ revenueId: 'r1', txHash }], 'r1'))
      .mockResolvedValueOnce(page([{ revenueId: 'r2', txHash }], 'r2'));
    await expect(scanJsonValidateCashEvidence({ ...config, fetchImpl })).rejects.toThrow('CASH_SCAN_DUPLICATE_TRANSACTION');
  });
  it('reports a mismatched record without inventing a verified transfer', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(page([{ revenueId: 'r1', txHash, receiptId: 'rcpt1' }], 'r1'))
      .mockResolvedValueOnce(page([], null));
    expect(await scanJsonValidateCashEvidence({ ...config, fetchImpl })).toMatchObject({
      scanned: 1, candidates: [{ status: 'EVIDENCE_MISMATCH', cashEngineAcceptance: 'NOT_VERIFIED' }],
    });
  });
  it.each(['receiptId', 'jobId', 'settlementId'])('rejects duplicate %s across distinct transfers', async key => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(page([{ revenueId: 'r1', txHash, [key]: 'shared' }], 'r1'))
      .mockResolvedValueOnce(page([{ revenueId: 'r2', txHash: '0x' + 'b'.repeat(64), [key]: 'shared' }], 'r2'));
    await expect(scanJsonValidateCashEvidence({ ...config, fetchImpl })).rejects.toThrow('CASH_SCAN_DUPLICATE_IDENTITY:' + key);
    expect(reader.chainId).not.toHaveBeenCalled();
  });
  it('never sends a token to an unknown origin', async () => {
    const fetchImpl = vi.fn();
    await expect(scanJsonValidateCashEvidence({ ...config, origin: 'https://example.org', fetchImpl })).rejects.toThrow('CASH_SCAN_CONFIG_INVALID');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

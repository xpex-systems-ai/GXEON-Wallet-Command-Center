import { verifyJsonValidateCashCandidate, type CashChainReader } from './jsonValidateCashVerifier.js';

type EvidenceRecord = Record<string, unknown>;
type ScanConfig = { origin: string; token: string; expectedRecipient: string; reader: CashChainReader; fetchImpl?: typeof fetch };
const SERVICE = 'gxeon_json_validate_v1';
const SOURCE = 'json_validate_postgresql';

// Consumer-side bounded snapshot scan. Credentials stay server-side.
// Does not accept or book a payment; returns candidates for independent review.
// An interrupted or malformed scan fails as a whole instead of reporting zero.
export async function scanJsonValidateCashEvidence(config: ScanConfig) {
  const origin = new URL(config.origin);
  if (origin.protocol !== 'https:' || origin.username || origin.password ||
      origin.port || origin.pathname !== '/' || origin.search || origin.hash ||
      !(origin.hostname === 'gxeon-wallet-command-center.vercel.app' ||
        /^gxeon-wallet-command-center-[a-z0-9]+-xpex-neural\.vercel\.app$/.test(origin.hostname)) ||
      config.token.length < 32) throw new Error('CASH_SCAN_CONFIG_INVALID');
  const fetchImpl = config.fetchImpl ?? fetch;
  const seen = new Set<string>();
  const seenIdentities = new Map<string, Set<string>>(['receiptId', 'jobId', 'settlementId'].map(key => [key, new Set<string>()]));
  const rows: EvidenceRecord[] = [];
  let cursor = '';
  const limit = 10;
  for (let pageIndex = 0; pageIndex < 3; pageIndex++) {
    const url = new URL('/x402/json-validate-cash-evidence', origin);
    url.searchParams.set('limit', String(limit));
    url.searchParams.set('after', cursor);
    const response = await fetchImpl(url, { headers: { authorization: 'Bearer ' + config.token }, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error('CASH_SCAN_HTTP_' + response.status);
    const page = await response.json();
    if (page?.serviceId !== SERVICE || page.source !== SOURCE || page.cashEngineAcceptance !== 'NOT_VERIFIED' ||
        page.reconciliation !== 'PENDING_INDEPENDENT_ACCEPTANCE' || !Array.isArray(page.records) || page.records.length > limit) {
      throw new Error('CASH_SCAN_INVALID_PAGE');
    }
    if (page.records.length === 0) {
      if (page.nextCursor !== null) throw new Error('CASH_SCAN_INVALID_CURSOR');
      const candidates = [];
      for (const row of rows) {
        candidates.push({ revenueId: row.revenueId, txHash: row.txHash, receiptId: row.receiptId,
          ...(await verifyJsonValidateCashCandidate(row, config.expectedRecipient, config.reader)) });
      }
      return { scanned: rows.length, candidates, cashEngineAcceptance: 'NOT_VERIFIED' as const };
    }
    for (const row of page.records) {
      if (!row || typeof row.revenueId !== 'string' || !/^[a-zA-Z0-9:_-]{1,256}$/.test(row.revenueId) ||
          row.revenueId <= cursor || typeof row.txHash !== 'string' || !/^0x[0-9a-f]{64}$/i.test(row.txHash)) {
        throw new Error('CASH_SCAN_INVALID_RECORD');
      }
      const tx = row.txHash.toLowerCase();
      if (seen.has(tx)) throw new Error('CASH_SCAN_DUPLICATE_TRANSACTION');
      seen.add(tx);
      for (const [key, identities] of seenIdentities) {
        const value = row[key];
        if (typeof value !== 'string' || value.length === 0) continue;
        if (identities.has(value)) throw new Error('CASH_SCAN_DUPLICATE_IDENTITY:' + key);
        identities.add(value);
      }
      rows.push(row);
      cursor = row.revenueId;
    }
    if (page.nextCursor !== cursor) throw new Error('CASH_SCAN_INVALID_CURSOR');
  }
  throw new Error('CASH_SCAN_PAGE_LIMIT');
}
